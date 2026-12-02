import React, { useEffect, useState } from 'react';
import { AlertTriangle, Car, CheckCircle, Clock, QrCode, Send, ShieldCheck } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import {
  generateTripQr,
  mergeQrHistory,
  validateDriverQr,
  validateQrTtl,
  QR_TOKEN_MAX_LENGTH,
  QR_TTL_MAX_SECONDS,
  QR_TTL_MIN_SECONDS,
  type GeneratedQrState,
  type QrPassStatus,
  type QrValidationResult,
  type QrVisualStatus,
} from '../../qr-validator';

interface QrValidatorPanelProps {
  apiBase: string;
}

function getQrVisualStyle(status: QrVisualStatus) {
  switch (status) {
    case 'VALIDO':
      return { color: '#10b981', bg: 'rgba(16, 185, 129, 0.12)', border: '#10b981', badgeClass: 'badge-success' };
    case 'EXPIRADO':
    case 'REEMPLAZADO':
    case 'NO_AUTENTICADO':
    case 'SIN_PERMISO':
      return { color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.12)', border: '#f59e0b', badgeClass: 'badge-warning' };
    case 'YA_USADO':
    case 'NO_ENCONTRADO':
    case 'VIAJE_INVALIDO':
    case 'ERROR':
    default:
      return { color: '#ef4444', bg: 'rgba(239, 68, 68, 0.12)', border: '#ef4444', badgeClass: 'badge-danger' };
  }
}

function passBadgeClass(estado: QrPassStatus): string {
  if (estado === 'VIGENTE') return 'badge-success';
  if (estado === 'REEMPLAZADO' || estado === 'EXPIRADO') return 'badge-warning';
  return 'badge-danger';
}

/**
 * Panel RF-8.3 / RNF-15: el pasajero genera su QR vectorial y el conductor lo
 * valida contra `POST /api/v1/qr/validaciones` (JWT SERVICIO + Idempotency-Key).
 */
export const QrValidatorPanel: React.FC<QrValidatorPanelProps> = ({ apiBase }) => {
  const [qrTripId, setQrTripId] = useState('550e8400-e29b-41d4-a716-446655443021');
  const [qrPassengerId, setQrPassengerId] = useState('c1e00000-0000-4000-8000-000000000001');
  const [qrTtlSeconds, setQrTtlSeconds] = useState('300');
  const [generatedQr, setGeneratedQr] = useState<GeneratedQrState | null>(null);
  const [qrHistory, setQrHistory] = useState<GeneratedQrState[]>([]);
  const [qrGenerateLoading, setQrGenerateLoading] = useState(false);
  const [qrGenerateError, setQrGenerateError] = useState<string | null>(null);
  const [qrSecondsLeft, setQrSecondsLeft] = useState<number | null>(null);
  const [verifyTripId, setVerifyTripId] = useState('550e8400-e29b-41d4-a716-446655443021');
  const [verifyToken, setVerifyToken] = useState('');
  const [verifyResult, setVerifyResult] = useState<QrValidationResult | null>(null);
  const [verifyLoading, setVerifyLoading] = useState(false);

  const activeToken = generatedQr?.token;
  const activeExpiresAt = generatedQr?.expiraEn;
  const activeIsVigente = generatedQr?.estado === 'VIGENTE';

  // Cuenta regresiva: sólo corre mientras el QR está VIGENTE y se detiene al llegar a 0.
  useEffect(() => {
    const expiresMs = activeExpiresAt ? new Date(activeExpiresAt).getTime() : Number.NaN;
    if (!activeToken || !Number.isFinite(expiresMs)) {
      setQrSecondsLeft(null);
      return;
    }

    const computeRemaining = () => Math.max(0, Math.ceil((expiresMs - Date.now()) / 1000));
    setQrSecondsLeft(computeRemaining());
    if (!activeIsVigente) {
      return;
    }

    let timer: number | undefined;
    const tick = () => {
      const remaining = computeRemaining();
      setQrSecondsLeft(remaining);
      if (remaining === 0) {
        window.clearInterval(timer);
        setGeneratedQr((prev) =>
          prev && prev.token === activeToken && prev.estado === 'VIGENTE' ? { ...prev, estado: 'EXPIRADO' } : prev,
        );
        setQrHistory((prev) =>
          prev.map((item) =>
            item.token === activeToken && item.estado === 'VIGENTE' ? { ...item, estado: 'EXPIRADO' } : item,
          ),
        );
      }
    };
    timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [activeToken, activeExpiresAt, activeIsVigente]);

  const handleGenerateQr = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!qrTripId.trim() || !qrPassengerId.trim()) {
      setQrGenerateError('Ingresá el ID del viaje y el ID del pasajero.');
      return;
    }
    const ttl = validateQrTtl(qrTtlSeconds);
    if (!ttl.ok) {
      setQrGenerateError(ttl.error);
      return;
    }
    setQrGenerateLoading(true);
    setQrGenerateError(null);
    setVerifyResult(null);
    try {
      const issued = await generateTripQr(apiBase, {
        viajeId: qrTripId,
        clienteId: qrPassengerId,
        validezSegundos: ttl.value,
      });
      setGeneratedQr(issued);
      setQrHistory((prev) => mergeQrHistory(prev, issued));
      setVerifyTripId(issued.viajeId);
      setVerifyToken(issued.token);
    } catch (err: any) {
      setQrGenerateError(err?.message || 'Error al solicitar generación de QR al backend.');
    } finally {
      setQrGenerateLoading(false);
    }
  };

  const handleVerifyQr = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!verifyToken.trim() || !verifyTripId.trim()) {
      setVerifyResult({
        status: 'ERROR',
        badgeLabel: 'Datos incompletos',
        title: 'Falta token o ID de viaje',
        detail: 'Ingresá tanto el ID del viaje del conductor como el token del QR escaneado.',
      });
      return;
    }
    setVerifyLoading(true);
    try {
      const result = await validateDriverQr(apiBase, {
        token: verifyToken,
        viajeId: verifyTripId,
      });
      setVerifyResult(result);

      const scannedToken = verifyToken.trim();
      const mappedPassStatus: QrPassStatus | null =
        result.status === 'VALIDO' || result.status === 'YA_USADO'
          ? 'USADO'
          : result.status === 'REEMPLAZADO'
            ? 'REEMPLAZADO'
            : result.status === 'EXPIRADO'
              ? 'EXPIRADO'
              : null;

      if (mappedPassStatus) {
        setGeneratedQr((prev) =>
          prev && prev.token === scannedToken ? { ...prev, estado: mappedPassStatus } : prev,
        );
        setQrHistory((prev) =>
          prev.map((item) => (item.token === scannedToken ? { ...item, estado: mappedPassStatus } : item)),
        );
      }
    } catch (err: any) {
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      setVerifyResult({
        status: 'ERROR',
        badgeLabel: timedOut ? 'Tiempo agotado' : 'Sin conexión',
        title: timedOut ? 'El backend no respondió a tiempo' : 'Error de red',
        detail: 'No se pudo completar POST /api/v1/qr/validaciones. Verificá que el backend M8 esté en ejecución.',
      });
    } finally {
      setVerifyLoading(false);
    }
  };

  return (
    <div className="w-full min-w-0" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '24px' }}>
        {/* ── PANEL PASAJERO: GENERACIÓN Y QR VECTORIAL ── */}
        <div className="glass-card min-w-0">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', gap: '8px', flexWrap: 'wrap' }}>
            <h3 style={{ fontSize: '18px', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <QrCode size={18} color="#6366f1" /> Pasajero: Código QR del Viaje
            </h3>
            <span className="badge badge-info">POST /api/v1/viajes/:viajeId/qr</span>
          </div>
          <p style={{ color: '#9ca3af', fontSize: '13px', marginBottom: '16px' }}>
            Genera el pase QR vectorial de un solo uso para mostrar al conductor al abordar. Si generás uno nuevo para el mismo viaje, el anterior pasa a estado <strong>Reemplazado</strong>.
          </p>

          <form onSubmit={handleGenerateQr} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div className="form-group">
              <label className="form-label" htmlFor="input-qr-trip">ID del Viaje (viajeId)</label>
              <input
                id="input-qr-trip"
                className="form-input"
                value={qrTripId}
                maxLength={100}
                onChange={(e) => setQrTripId(e.target.value)}
              />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <div className="form-group">
                <label className="form-label" htmlFor="input-qr-client">ID del Cliente (clienteId)</label>
                <input
                  id="input-qr-client"
                  className="form-input"
                  value={qrPassengerId}
                  maxLength={100}
                  onChange={(e) => setQrPassengerId(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="input-qr-ttl">
                  Validez TTL (segundos, {QR_TTL_MIN_SECONDS}–{QR_TTL_MAX_SECONDS})
                </label>
                <input
                  id="input-qr-ttl"
                  type="number"
                  inputMode="numeric"
                  min={QR_TTL_MIN_SECONDS}
                  max={QR_TTL_MAX_SECONDS}
                  step={1}
                  className="form-input"
                  value={qrTtlSeconds}
                  onChange={(e) => setQrTtlSeconds(e.target.value)}
                />
              </div>
            </div>

            <button
              id="btn-generate-qr"
              type="submit"
              className="btn btn-primary"
              disabled={qrGenerateLoading}
            >
              <QrCode size={16} />
              {qrGenerateLoading
                ? 'Generando QR...'
                : generatedQr && generatedQr.viajeId === qrTripId.trim()
                  ? 'Regenerar QR (Reemplaza el anterior)'
                  : 'Generar Código QR Vectorial'}
            </button>

            {qrGenerateError && (
              <div
                role="alert"
                style={{
                  padding: '10px 14px',
                  borderRadius: '8px',
                  background: 'rgba(239, 68, 68, 0.12)',
                  border: '1px solid #ef4444',
                  color: '#ef4444',
                  fontSize: '13px',
                }}
              >
                {qrGenerateError}
              </div>
            )}

            {generatedQr && (
              <div
                style={{
                  marginTop: '8px',
                  padding: '18px',
                  borderRadius: '12px',
                  background: 'rgba(0, 0, 0, 0.25)',
                  border: '1px solid var(--border-color)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '12px',
                }}
              >
                <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <span className={`badge ${passBadgeClass(generatedQr.estado)}`} role="status" aria-live="polite">
                    Estado Pasajero: {generatedQr.estado}
                  </span>
                  <span style={{ fontSize: '11px', color: '#9ca3af' }}>SVG Vectorial · {generatedQr.viajeId}</span>
                </div>

                <div
                  className="qr-preview-box"
                  style={{
                    opacity: generatedQr.estado === 'VIGENTE' ? 1 : 0.45,
                    transition: 'opacity 0.2s ease',
                  }}
                >
                  <QRCodeSVG
                    value={generatedQr.token}
                    size={192}
                    level="M"
                    includeMargin
                    bgColor="#ffffff"
                    fgColor="#0b0f19"
                    title={`Código QR del viaje ${generatedQr.viajeId} (${generatedQr.estado})`}
                  />
                </div>

                <span style={{ fontSize: '12px', color: qrSecondsLeft === 0 ? '#f59e0b' : '#9ca3af', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Clock size={14} />
                  Expira: {new Date(generatedQr.expiraEn).toLocaleTimeString()}
                  {qrSecondsLeft !== null && (
                    <strong>({qrSecondsLeft > 0 ? `${qrSecondsLeft}s restantes` : 'Tiempo agotado'})</strong>
                  )}
                </span>

                <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <code
                    style={{
                      fontSize: '11px',
                      background: 'rgba(0,0,0,0.4)',
                      padding: '8px 10px',
                      borderRadius: '6px',
                      wordBreak: 'break-all',
                      textAlign: 'center',
                      color: '#38bdf8',
                    }}
                  >
                    {generatedQr.token}
                  </code>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setVerifyTripId(generatedQr.viajeId);
                      setVerifyToken(generatedQr.token);
                      setVerifyResult(null);
                    }}
                  >
                    <Send size={13} /> Enviar este token al lector del conductor
                  </button>
                </div>
              </div>
            )}

            {qrHistory.length > 1 && (
              <div style={{ marginTop: '4px', padding: '12px', borderRadius: '10px', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border-color)' }}>
                <div style={{ fontSize: '12px', fontWeight: 600, color: '#9ca3af', marginBottom: '8px' }}>
                  Tokens recientes de la sesión (útil para probar Reemplazado / Ya Usado):
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {qrHistory.map((item) => (
                    <div
                      key={item.token}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '8px',
                        fontSize: '11px',
                        padding: '6px 8px',
                        borderRadius: '6px',
                        background: 'rgba(0,0,0,0.25)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', overflow: 'hidden' }}>
                        <span
                          className={`badge ${passBadgeClass(item.estado)}`}
                          style={{ fontSize: '10px', padding: '2px 7px' }}
                        >
                          {item.estado}
                        </span>
                        <code style={{ color: '#d1d5db', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '170px' }}>
                          {item.token}
                        </code>
                      </div>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '3px 8px', fontSize: '11px' }}
                        onClick={() => {
                          setVerifyTripId(item.viajeId);
                          setVerifyToken(item.token);
                          setVerifyResult(null);
                        }}
                      >
                        Cargar en lector
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </form>
        </div>

        {/* ── PANEL CONDUCTOR: LECTOR SIMULADO (POST /api/v1/qr/validaciones) ── */}
        <div className="glass-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', gap: '8px', flexWrap: 'wrap' }}>
            <h3 style={{ fontSize: '18px', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Car size={18} color="#10b981" /> Conductor: Lector Simulado de Inicio
            </h3>
            <span className="badge badge-info">POST /api/v1/qr/validaciones</span>
          </div>
          <p style={{ color: '#9ca3af', fontSize: '13px', marginBottom: '16px' }}>
            Simula el escaneo del QR del pasajero antes de iniciar el viaje. Consume el token de forma atómica y refleja los estados reales del backend (<strong>Válido</strong>, <strong>Expirado</strong>, <strong>Reemplazado</strong>, <strong>Ya Usado</strong>, <strong>404</strong> y errores de autenticación <strong>401/403</strong>).
          </p>

          <form onSubmit={handleVerifyQr} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div className="form-group">
              <label className="form-label" htmlFor="input-verify-trip">ID del Viaje del Conductor (viajeId)</label>
              <input
                id="input-verify-trip"
                className="form-input"
                placeholder="Ej. 550e8400-e29b-41d4-a716-446655443021"
                value={verifyTripId}
                maxLength={100}
                onChange={(e) => setVerifyTripId(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="input-verify-token">Token del QR Escaneado</label>
              <input
                id="input-verify-token"
                className="form-input"
                placeholder="Pegá o cargá el token escaneado..."
                value={verifyToken}
                maxLength={QR_TOKEN_MAX_LENGTH}
                autoComplete="off"
                onChange={(e) => setVerifyToken(e.target.value)}
              />
            </div>

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button
                id="btn-verify-qr"
                type="submit"
                className="btn btn-primary"
                style={{ flex: 1 }}
                disabled={verifyLoading}
              >
                <ShieldCheck size={16} /> {verifyLoading ? 'Validando...' : 'Escanear y Validar QR'}
              </button>
              <button
                type="button"
                id="btn-simulate-qr-404"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setVerifyToken(`qr-inexistente-${Date.now()}`);
                  setVerifyResult(null);
                }}
                title="Carga un token inexistente para probar la respuesta HTTP 404"
              >
                Cargar Token 404
              </button>
            </div>

            <div role="status" aria-live="polite" aria-atomic="true">
              {verifyResult && (() => {
                const visual = getQrVisualStyle(verifyResult.status);
                return (
                  <div
                    id="qr-validation-result"
                    style={{
                      marginTop: '8px',
                      padding: '18px',
                      borderRadius: '12px',
                      background: visual.bg,
                      border: `1px solid ${visual.border}`,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: visual.color, fontWeight: 700, fontSize: '15px' }}>
                        {verifyResult.status === 'VALIDO' ? <CheckCircle size={20} /> : <AlertTriangle size={20} />}
                        {verifyResult.title}
                      </div>
                      <span className={`badge ${visual.badgeClass}`}>
                        {verifyResult.badgeLabel}
                      </span>
                    </div>

                    <p style={{ fontSize: '13px', color: '#e5e7eb', marginBottom: '8px' }}>
                      {verifyResult.detail}
                    </p>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', fontSize: '11px', color: '#9ca3af' }}>
                      {verifyResult.viajeId && (
                        <span>Viaje: <code style={{ color: '#e5e7eb' }}>{verifyResult.viajeId}</code></span>
                      )}
                      {verifyResult.usadoEn && (
                        <span>Usado: <code style={{ color: '#10b981' }}>{new Date(verifyResult.usadoEn).toLocaleTimeString()}</code></span>
                      )}
                      {verifyResult.errorType && (
                        <span>Contrato RFC 9457: <code style={{ color: visual.color }}>{verifyResult.errorType}</code></span>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>

            <div style={{ marginTop: '6px', padding: '12px 14px', borderRadius: '10px', background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border-color)' }}>
              <div style={{ fontSize: '12px', fontWeight: 600, color: '#9ca3af', marginBottom: '8px' }}>
                Estados visuales contemplados:
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                <span className="badge badge-success">Válido · HTTP 200</span>
                <span className="badge badge-warning">Expirado · HTTP 422</span>
                <span className="badge badge-warning">Reemplazado · HTTP 409</span>
                <span className="badge badge-danger">Ya Usado · HTTP 409</span>
                <span className="badge badge-danger">No Encontrado · HTTP 404</span>
                <span className="badge badge-warning">No Autenticado · HTTP 401</span>
                <span className="badge badge-warning">Sin Permiso · HTTP 403</span>
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
