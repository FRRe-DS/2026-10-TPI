"""Provision disposable identities on the dedicated loopback Keycloak instance."""

import base64
from contextlib import contextmanager
from http.client import HTTPConnection, HTTPException
import json
from secrets import token_hex, token_urlsafe
import sys
from urllib.parse import urlencode


ORIGIN = 'http://127.0.0.1:8080'
ADMIN_CLIENT = 'm8-k6-bootstrap'
USERS_CLIENT = 'm8-k6-users'
SERVICE_CLIENT = 'm8-k6-service'
TOKEN_PATH = '/protocol/openid-connect/token'
TOKEN_LIFETIME = 1800


class KeycloakError(RuntimeError):
    pass


def request(method, path, expected, *, form=None, body=None, bearer=None):
    # A literal host and http.client avoid inherited proxy settings and redirects.
    connection = HTTPConnection('127.0.0.1', 8080, timeout=5)
    headers = {'Accept': 'application/json'}
    data = None
    if bearer:
        headers['Authorization'] = f'Bearer {bearer}'
    if body is not None:
        data = json.dumps(body).encode()
        headers['Content-Type'] = 'application/json'
    if form is not None:
        data = urlencode(form).encode()
        headers['Content-Type'] = 'application/x-www-form-urlencoded'
    try:
        connection.request(method, path, data, headers)
        response = connection.getresponse()
        if response.status != expected:
            raise KeycloakError(f'Keycloak {method}: HTTP {response.status}')
        if expected == 200:
            result = json.loads(response.read(64 * 1024))
            if not isinstance(result, dict):
                raise ValueError('Expected an object')
            return result
    except (OSError, HTTPException, ValueError):
        raise KeycloakError(f'Keycloak {method}: connection or response failed') from None
    finally:
        connection.close()


def credentials(client, secret):
    return {'grant_type': 'client_credentials', 'client_id': client, 'client_secret': secret}


def access_token(realm, form):
    result = request('POST', f'/realms/{realm}{TOKEN_PATH}', 200, form=form)
    token = result.get('access_token')
    if not isinstance(token, str) or not token or not token.isascii() or any(c.isspace() for c in token):
        raise KeycloakError('Keycloak did not return an access token')
    return token, result.get('expires_in')


def realm_fixture(realm, passwords, service_secret):
    def mapper(kind, source):
        return {
            'name': 'm8-role', 'protocol': 'openid-connect', 'protocolMapper': kind,
            'config': {'claim.name': 'rol', 'jsonType.label': 'String', 'access.token.claim': 'true', **source},
        }

    return {
        'realm': realm, 'enabled': True, 'sslRequired': 'none', 'accessTokenLifespan': TOKEN_LIFETIME,
        'clients': [
            {'clientId': USERS_CLIENT, 'protocol': 'openid-connect', 'enabled': True, 'publicClient': True,
             'standardFlowEnabled': False, 'directAccessGrantsEnabled': True,
             'protocolMappers': [mapper('oidc-usermodel-attribute-mapper', {'user.attribute': 'rol'})]},
            {'clientId': SERVICE_CLIENT, 'protocol': 'openid-connect', 'enabled': True, 'publicClient': False,
             'secret': service_secret, 'serviceAccountsEnabled': True, 'standardFlowEnabled': False,
             'directAccessGrantsEnabled': False,
             'protocolMappers': [mapper('oidc-hardcoded-claim-mapper', {'claim.value': 'SERVICIO'})]},
        ],
        'users': [
            {'username': role.lower(), 'enabled': True, 'firstName': 'k6', 'lastName': 'Fixture',
             'email': f'{role.lower()}@example.invalid', 'attributes': {'rol': [role]},
             'credentials': [{'type': 'password', 'value': password, 'temporary': False}]}
            for role, password in passwords.items()
        ],
    }


def identity_token(realm, role, form):
    token, expires_in = access_token(realm, form)
    try:
        _, encoded, _ = token.split('.')
        claims = json.loads(base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)))
        if (not isinstance(claims, dict) or claims.get('iss') != f'{ORIGIN}/realms/{realm}'
                or claims.get('rol') != role or not isinstance(claims.get('sub'), str) or not claims['sub']
                or not isinstance(expires_in, int) or expires_in < TOKEN_LIFETIME - 60):
            raise ValueError('Unexpected fixture claims or lifetime')
    except ValueError:
        raise KeycloakError(f'Keycloak returned an invalid {role} fixture token') from None
    # This reads the subject of a token just issued by Keycloak, not a signature verification.
    return claims['sub'], token


@contextmanager
def identities(admin_secret):
    realm = f'm8-k6-{token_hex(8)}'
    passwords = {role: token_urlsafe(24) for role in ('CLIENTE', 'OPERADOR')}
    service_secret = token_urlsafe(32)
    admin_form = credentials(ADMIN_CLIENT, admin_secret)
    admin, _ = access_token('master', admin_form)
    request('POST', '/admin/realms', 201, bearer=admin, body=realm_fixture(realm, passwords, service_secret))
    try:
        def user_token(role):
            return identity_token(realm, role, {'grant_type': 'password', 'client_id': USERS_CLIENT,
                                                'username': role.lower(), 'password': passwords[role]})

        subject, client = user_token('CLIENTE')
        _, operator = user_token('OPERADOR')
        _, service = identity_token(realm, 'SERVICIO', credentials(SERVICE_CLIENT, service_secret))
        yield {'CLIENT_ID': subject, 'K6_QR_TOKEN': client, 'K6_NOTIFICATION_TOKEN': operator,
               'K6_SERVICE_TOKEN': service}
    finally:
        try:
            admin, _ = access_token('master', admin_form)
            request('DELETE', f'/admin/realms/{realm}', 204, bearer=admin)
        except KeycloakError as exc:
            print(f'Could not remove disposable realm {realm}: {exc}', file=sys.stderr)
