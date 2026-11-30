import base64
from contextlib import contextmanager, redirect_stderr, redirect_stdout
import io
import json
import os
import unittest
from unittest.mock import patch

import keycloak
import run_suite


SECRET = 'test-admin-secret'


def token(realm, role):
    claims = {'iss': f'{keycloak.ORIGIN}/realms/{realm}', 'sub': f'fixture-{role}', 'rol': role}
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('=')
    return f'header.{payload}.signature'


class ProvisioningTests(unittest.TestCase):
    def test_provisions_and_releases_only_its_realm_and_gets_three_tokens(self):
        calls = []

        def request(method, path, expected, **kwargs):
            calls.append((method, path, expected, kwargs))
            if path.startswith('/realms/master/'):
                self.assertEqual(kwargs['form'], {'grant_type': 'client_credentials',
                                                  'client_id': 'm8-k6-bootstrap', 'client_secret': SECRET})
                return {'access_token': 'admin-token'}
            if method == 'POST' and path == '/admin/realms':
                fixture = kwargs['body']
                self.assertEqual(kwargs['bearer'], 'admin-token')
                self.assertGreaterEqual(fixture['accessTokenLifespan'], 4 * (95 + 65))
                self.assertEqual([user['attributes']['rol'] for user in fixture['users']],
                                 [['CLIENTE'], ['OPERADOR']])
                self.assertEqual(len({user['credentials'][0]['value'] for user in fixture['users']}), 2)
                return None
            if method == 'DELETE':
                self.assertEqual(kwargs['bearer'], 'admin-token')
                return None
            realm = path.split('/')[2]
            form = kwargs['form']
            fixture = calls[1][3]['body']
            self.assertEqual(realm, fixture['realm'])
            if form['grant_type'] == 'client_credentials':
                self.assertEqual(form['client_secret'], fixture['clients'][1]['secret'])
                role = 'SERVICIO'
            else:
                user = next(user for user in fixture['users'] if user['username'] == form['username'])
                self.assertEqual(form['password'], user['credentials'][0]['value'])
                role = user['attributes']['rol'][0]
            return {'access_token': token(realm, role), 'expires_in': 1800}

        with patch.object(keycloak, 'request', side_effect=request), keycloak.identities(SECRET) as env:
            realm = calls[1][3]['body']['realm']
            self.assertRegex(realm, r'^m8-k6-[0-9a-f]{16}$')
            self.assertEqual(env, {'CLIENT_ID': 'fixture-CLIENTE', 'K6_QR_TOKEN': token(realm, 'CLIENTE'),
                                   'K6_NOTIFICATION_TOKEN': token(realm, 'OPERADOR'),
                                   'K6_SERVICE_TOKEN': token(realm, 'SERVICIO')})
        self.assertEqual([call[0] for call in calls], ['POST'] * 6 + ['DELETE'])
        self.assertEqual(calls[-1][:3], ('DELETE', f'/admin/realms/{realm}', 204))

    def test_bad_claims_fail_closed_and_release_the_new_realm(self):
        responses = [{'access_token': 'admin'}, None, {'access_token': 'bad-token', 'expires_in': 1800},
                     {'access_token': 'admin'}, None]
        with patch.object(keycloak, 'request', side_effect=responses) as request:
            with self.assertRaisesRegex(keycloak.KeycloakError, 'CLIENTE'):
                with keycloak.identities(SECRET):
                    self.fail('Invalid tokens reached k6')
            realm = request.call_args_list[1].kwargs['body']['realm']
            self.assertEqual(request.call_args_list[-1].args, ('DELETE', f'/admin/realms/{realm}', 204))

    def test_rejects_redirect_without_forwarding_credentials_or_printing_response(self):
        with patch.object(keycloak, 'HTTPConnection') as connection:
            http = connection.return_value
            http.getresponse.return_value.status = 307
            with self.assertRaisesRegex(keycloak.KeycloakError, r'^Keycloak POST: HTTP 307$'):
                keycloak.request('POST', '/realms/master/protocol/openid-connect/token', 200,
                                 form={'client_secret': SECRET})
            connection.assert_called_once_with('127.0.0.1', 8080, timeout=5)
            http.request.assert_called_once()
            http.getresponse.return_value.read.assert_not_called()
            http.close.assert_called_once()


class KeycloakSuiteTests(unittest.TestCase):
    def invoke(self, mode, *, smoke_code=0, secret=SECRET):
        creds = {'CLIENT_ID': 'passenger', 'K6_QR_TOKEN': 'passenger-token',
                 'K6_NOTIFICATION_TOKEN': 'operator-token', 'K6_SERVICE_TOKEN': 'service-token'}
        events = []

        @contextmanager
        def provision(value):
            self.assertEqual(value, secret)
            events.append('provision')
            try:
                yield creds
            finally:
                events.append('release')

        out, err = io.StringIO(), io.StringIO()
        with (patch.dict(os.environ, {'K6_KEYCLOAK_ADMIN_SECRET': secret, 'PATH': '/usr/bin',
                                      'PERF_VUS': '1000', 'K6_CLIENT_POOL': 'ignored'}, clear=True),
              patch.object(run_suite.keycloak, 'identities', provision),
              patch.object(run_suite.run, 'run_k6', return_value=(smoke_code, None)) as smoke,
              patch.object(run_suite, 'run_campaign', return_value=0) as campaign,
              redirect_stdout(out), redirect_stderr(err)):
            try:
                code = run_suite.main([mode])
            except SystemExit as exc:
                code = exc.code
        expected = {'PATH': '/usr/bin', 'BASE_URL': 'http://127.0.0.1:3000', **creds}
        self.assertNotIn(SECRET, out.getvalue() + err.getvalue() + repr((smoke.call_args, campaign.call_args)))
        return code, smoke, campaign, events, expected, err.getvalue()

    def test_runs_smoke_then_full_campaign_with_generated_credentials(self):
        code, smoke, campaign, events, env, err = self.invoke('--keycloak')
        self.assertEqual((code, events, err), (0, ['provision', 'release'], ''))
        smoke.assert_called_once_with('mixed', env, 45)
        campaign.assert_called_once_with({**env, **run_suite.timing_environment()}, simulate=False)

    def test_smoke_only_and_failed_preflight_never_start_the_campaign(self):
        for mode, result in [('--keycloak-smoke', 0), ('--keycloak', 99)]:
            with self.subTest(mode=mode):
                code, smoke, campaign, events, env, err = self.invoke(mode, smoke_code=result)
                self.assertEqual((code, events), (result, ['provision', 'release']))
                self.assertEqual(err, 'M8 smoke failed; no load started. Check M8, Mailpit and k6.\n' if result else '')
                smoke.assert_called_once_with('mixed', env, 45)
                campaign.assert_not_called()

    def test_missing_admin_secret_stops_before_creating_a_realm_or_starting_k6(self):
        code, smoke, campaign, events, _, err = self.invoke('--keycloak', secret='')
        self.assertEqual((code, events), (2, []))
        self.assertIn('K6_KEYCLOAK_ADMIN_SECRET must be set', err)
        smoke.assert_not_called()
        campaign.assert_not_called()
