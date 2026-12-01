import React, { useState, useEffect, useCallback } from 'react';
import {
  Bell,
  QrCode,
  LifeBuoy,
  Send,
  CheckCircle,
  AlertTriangle,
  PlayCircle,
  ExternalLink,
  ShieldCheck,
  FileText,
  Download,
  Mail,
  RefreshCw,
  Clock,
  Database,
  Layers,
  Car,
  CreditCard,
  Calendar,
  Search,
  Filter,
  Menu,
  X,
} from 'lucide-react';
import { createSimulatorId, simulatorModules, trackSimulation } from './simulator';
import type { SimulationResult, SimulatorModule, SimulatorPayload } from './simulator';
import { authenticatedFetch, getBearerToken, openAuthenticatedPdf } from './auth';
import { TicketsBackoffice } from './modules/tickets/TicketsBackoffice';
import { QRCodeSVG } from 'qrcode.react';
import {
  generateTripQr,
  validateDriverQr,
  type GeneratedQrState,
  type QrValidationResult,
  type QrVisualStatus,
} from './qr-validator';

const API_BASE = (import.meta as any).env?.VITE_API_BASE_URL || 'http://localhost:3000/api/v1';

export default function App() {
  const [activeTab, setActiveTab] = useState<'overview' | 'tickets' | 'notifications' | 'documents' | 'qr' | 'simulator'>('overview');
  const [healthStatus, setHealthStatus] = useState<any>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // ─── Tickets (RF-8.7 / Overview stats) ───────────────────────────────────────
  const [tickets, setTickets] = useState<any[]>([]);

  // ─── Notificaciones (RF-8.1, RF-8.6) ──────────────────────────────────────────
  const [notifications, setNotifications] = useState<any[]>([]);
  const [notifFilterStatus, setNotifFilterStatus] = useState<string>('ALL');
  const [notifFilterRecipient, setNotifFilterRecipient] = useState<string>('');
  const [loadingNotifs, setLoadingNotifs] = useState(false);
  const [directNotif, setDirectNotif] = useState({
    channel: 'EMAIL',
    recipient: '',
    subject: '',
    content: '',
    referenceId: '',
    referenceType: 'TRIP',
  });
  const [directNotifMsg, setDirectNotifMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // ─── Comprobantes PDF (RF-8.4, RF-8.5) ────────────────────────────────────────
  const [receiptTripId, setReceiptTripId] = useState('trip-demo-9921');
  const [receiptPassengerId, setReceiptPassengerId] = useState('usr-p-101');
  const [receiptEmail, setReceiptEmail] = useState('pasajero.comprobante@ejemplo.com');
  const [receiptAmount, setReceiptAmount] = useState('3850.00');
  const [receiptDriver, setReceiptDriver] = useState('Roberto Gómez');
  const [receiptRegisterResult, setReceiptRegisterResult] = useState<any>(null);
  const [downloadTripId, setDownloadTripId] = useState('trip-demo-9921');
  const [resendTripId, setResendTripId] = useState('trip-demo-9921');
  const [resendEmail, setResendEmail] = useState('reenvio.destino@ejemplo.com');
  const [resendResult, setResendResult] = useState<any>(null);
  const [resendLoading, setResendLoading] = useState(false);

  // ─── QR (RF-8.3, RNF-15) ─────────────────────────────────────────────────────
  const [qrTripId, setQrTripId] = useState('trip-qr-3021');
  const [qrPassengerId, setQrPassengerId] = useState('usr-pax-88');
  const [qrTtlSeconds, setQrTtlSeconds] = useState(300);
  const [generatedQr, setGeneratedQr] = useState<GeneratedQrState | null>(null);
  const [qrHistory, setQrHistory] = useState<GeneratedQrState[]>([]);
  const [qrGenerateLoading, setQrGenerateLoading] = useState(false);
  const [qrGenerateError, setQrGenerateError] = useState<string | null>(null);
  const [qrSecondsLeft, setQrSecondsLeft] = useState<number | null>(null);
  const [verifyTripId, setVerifyTripId] = useState('trip-qr-3021');
  const [verifyToken, setVerifyToken] = useState('');
  const [verifyResult, setVerifyResult] = useState<QrValidationResult | null>(null);
  const [verifyLoading, setVerifyLoading] = useState(false);

  // ─── Simulador (M5, M6, M7, M9) ──────────────────────────────────────────────
  const [simulationLog, setSimulationLog] = useState<SimulationResult[]>([]);
  const [simSearchFilter, setSimSearchFilter] = useState('');
  const [simModuleFilter, setSimModuleFilter] = useState<SimulatorModule | 'ALL'>('ALL');
  const [submittingEvent, setSubmittingEvent] = useState(false);
  const lastEventResponse = simulationLog[0];
  const lastEventAccepted = lastEventResponse?.status === 202;
  const searchQuery = simSearchFilter.trim().toLowerCase();
  const filteredSimulationLog = simulationLog.filter(event =>
    (simModuleFilter === 'ALL' || event.module === simModuleFilter) &&
    [event.eventoId, event.eventType, event.referenceId, event.tripId, event.recipient]
      .some(value => value?.toLowerCase().includes(searchQuery)),
  );

  // M5: Solicitud y Asignación de Viaje
  const [simM5TripRequest, setSimM5TripRequest] = useState(() => ({
    viajeId: createSimulatorId(),
    passengerEmail: 'pasajero.m5@movilidad.com',
    passengerId: createSimulatorId(),
    origin: 'Av. 9 de Julio 1200, Resistencia',
    destination: 'UTN FRRe - French 414',
    vehicleType: 'AUTO',
    estimatedFare: 3200,
    tipoEvento: 'VIAJE_SOLICITADO',
  }));

  // M6: Ciclo y Finalización de Viaje
  const [simTripCompleted, setSimTripCompleted] = useState(() => ({
    tripId: createSimulatorId(),
    passengerEmail: 'pasajero.viaje@ejemplo.com',
    passengerId: createSimulatorId(),
    driverName: 'Martín Conductor',
    fare: 4200,
    origin: 'Av. San Martín 450',
    destination: 'Aeropuerto Internacional',
    tipoEvento: 'VIAJE_FINALIZADO',
  }));

  // M7: Tarifas y Pagos Capturados
  const [simPayment, setSimPayment] = useState(() => ({
    paymentId: createSimulatorId(),
    tripId: createSimulatorId(),
    userEmail: 'pasajero.pago@ejemplo.com',
    userId: createSimulatorId(),
    amount: 3850,
    paymentMethod: 'MERCADOPAGO',
    tipoEvento: 'PAGO_CAPTURADO',
  }));

  // M9: Reservas de Viajes Programados
  const [simReservation, setSimReservation] = useState(() => ({
    reservationId: createSimulatorId(),
    passengerEmail: 'pasajero.reserva@ejemplo.com',
    passengerId: createSimulatorId(),
    scheduledTime: '19:30',
    origin: 'Av. Sarmiento 1200',
    destination: 'Shopping Sarmiento',
    estimatedFare: 2950,
    tipoEvento: 'RESERVA_CONFIRMADA',
  }));

  // ─── Healthcheck inicial ───────────────────────────────────────────────────────
  const checkHealth = useCallback(() => {
    fetch(`${API_BASE}/health`)
      .then((res) => res.json())
      .then((data) => setHealthStatus(data))
      .catch(() => setHealthStatus({ status: 'offline' }));
  }, []);

  useEffect(() => {
    checkHealth();
  }, [checkHealth]);

  useEffect(() => {
    if (mobileMenuOpen) {
      document.body.style.overflow = 'hidden';
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setMobileMenuOpen(false);
      };
      window.addEventListener('keydown', handleKeyDown);
      return () => {
        document.body.style.overflow = '';
        window.removeEventListener('keydown', handleKeyDown);
      };
    } else {
      document.body.style.overflow = '';
    }
  }, [mobileMenuOpen]);

  // ─── Carga de Tickets para Métricas del Overview ─────────────────────────────
  const fetchTickets = useCallback(async () => {
    try {
      const res = await authenticatedFetch(API_BASE, `${API_BASE}/support/tickets`, {}, 'OPERADOR');
      if (res.ok) {
        const data = await res.json();
        setTickets(Array.isArray(data) ? data : (data.items || []));
      }
    } catch {
      // Ignorar fallo silencioso en overview
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'overview') {
      fetchTickets();
    }
  }, [activeTab, fetchTickets]);

  // ─── Carga de Notificaciones desde Supabase (RF-8.6) ──────────────────────────
  const fetchNotifications = useCallback(async () => {
    setLoadingNotifs(true);
    setDirectNotifMsg(null);
    try {
      const params = new URLSearchParams();
      if (notifFilterStatus && notifFilterStatus !== 'ALL') {
        params.append('status', notifFilterStatus);
      }
      if (notifFilterRecipient.trim()) {
        params.append('recipient', notifFilterRecipient.trim());
      }
      const query = params.toString() ? `?${params.toString()}` : '';
      const res = await authenticatedFetch(API_BASE, `${API_BASE}/notifications/logs${query}`, {}, 'OPERADOR');
      if (res.ok) {
        const data = await res.json();
        setNotifications(Array.isArray(data) ? data : []);
      }
    } catch {
      // Si falla la conexión directa, se mantiene el estado
    } finally {
      setLoadingNotifs(false);
    }
  }, [notifFilterStatus, notifFilterRecipient]);

  useEffect(() => {
    if (activeTab === 'notifications' || activeTab === 'overview') {
      fetchNotifications();
    }
  }, [activeTab, fetchNotifications]);

  const handleSendDirectNotification = async (e: React.FormEvent) => {
    e.preventDefault();
    setDirectNotifMsg(null);
    try {
      const payload: any = {
        channel: directNotif.channel,
        recipient: directNotif.recipient.trim(),
        subject: directNotif.subject.trim(),
        content: directNotif.content.trim(),
      };
      if (directNotif.referenceId.trim()) {
        payload.referenceId = directNotif.referenceId.trim();
        payload.referenceType = directNotif.referenceType;
      }
      const res = await authenticatedFetch(API_BASE, `${API_BASE}/notifications/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setDirectNotifMsg({ type: 'success', text: `Notificación enviada a ${directNotif.recipient}. Estado: ${data.status}` });
        setDirectNotif({
          channel: 'EMAIL',
          recipient: '',
          subject: '',
          content: '',
          referenceId: '',
          referenceType: 'TRIP',
        });
        fetchNotifications();
      } else {
        setDirectNotifMsg({ type: 'error', text: data.message || 'Error al enviar la notificación.' });
      }
    } catch {
      setDirectNotifMsg({ type: 'error', text: 'Error de conexión con el backend.' });
    }
  };

  // ─── Comprobantes PDF (RF-8.4, RF-8.5) ────────────────────────────────────────
  const handleRegisterReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    setReceiptRegisterResult(null);
    try {
      const res = await authenticatedFetch(API_BASE, `${API_BASE}/documents/receipts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tripId: receiptTripId.trim(),
          passengerId: receiptPassengerId.trim(),
          passengerEmail: receiptEmail.trim(),
          amount: parseFloat(receiptAmount) || 1000,
          currency: 'ARS',
          driverName: receiptDriver.trim(),
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setReceiptRegisterResult({ success: true, data });
        setDownloadTripId(receiptTripId.trim());
        setResendTripId(receiptTripId.trim());
      } else {
        setReceiptRegisterResult({ success: false, message: Array.isArray(data.message) ? data.message.join(', ') : data.message });
      }
    } catch {
      setReceiptRegisterResult({ success: false, message: 'Fallo de conexión al registrar comprobante.' });
    }
  };

  const handleDownloadPdf = (tripIdToDownload: string) => {
    const url = `${API_BASE}/documents/receipts/${encodeURIComponent(tripIdToDownload.trim())}/download`;
    void openAuthenticatedPdf(API_BASE, url, `comprobante-${tripIdToDownload.trim()}.pdf`);
  };

  const handleResendReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    setResendResult(null);
    setResendLoading(true);
    try {
      const res = await authenticatedFetch(API_BASE, `${API_BASE}/documents/receipts/resend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tripId: resendTripId.trim(),
          email: resendEmail.trim(),
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setResendResult({
          success: true,
          message: `Comprobante ${data.receiptCode} reenviado exitosamente a ${data.sentTo} con adjunto PDF.`,
        });
        fetchNotifications();
      } else {
        setResendResult({ success: false, message: data.message || 'Error en el reenvío del comprobante.' });
      }
    } catch {
      setResendResult({ success: false, message: 'Error de conexión con el servicio de correo.' });
    } finally {
      setResendLoading(false);
    }
  };

  // ─── QR Code (RF-8.3, RNF-08, RNF-15) ────────────────────────────────────────
  useEffect(() => {
    if (!generatedQr?.expiraEn) {
      setQrSecondsLeft(null);
      return;
    }

    const updateCountdown = () => {
      const remaining = Math.max(0, Math.ceil((new Date(generatedQr.expiraEn).getTime() - Date.now()) / 1000));
      setQrSecondsLeft(remaining);
      if (remaining === 0) {
        setGeneratedQr((prev) => (prev && prev.estado === 'VIGENTE' ? { ...prev, estado: 'EXPIRADO' } : prev));
        setQrHistory((prev) =>
          prev.map((item) =>
            item.token === generatedQr.token && item.estado === 'VIGENTE'
              ? { ...item, estado: 'EXPIRADO' }
              : item,
          ),
        );
      }
    };

    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, [generatedQr?.token, generatedQr?.expiraEn]);

  const handleGenerateQr = async () => {
    if (!qrTripId.trim() || !qrPassengerId.trim()) {
      setQrGenerateError('Ingresá el ID del viaje y el ID del pasajero.');
      return;
    }
    setQrGenerateLoading(true);
    setQrGenerateError(null);
    setVerifyResult(null);
    try {
      const issued = await generateTripQr(API_BASE, {
        viajeId: qrTripId,
        clienteId: qrPassengerId,
        validezSegundos: qrTtlSeconds,
      });
      setGeneratedQr(issued);
      setQrHistory((prev) => [
        issued,
        ...prev
          .map((item) =>
            item.viajeId === issued.viajeId && item.estado === 'VIGENTE'
              ? { ...item, estado: 'REEMPLAZADO' as const }
              : item,
          )
          .slice(0, 5),
      ]);
      setVerifyTripId(issued.viajeId);
      setVerifyToken(issued.token);
    } catch (err: any) {
      setQrGenerateError(err?.message || 'Error al solicitar generación de QR al backend.');
    } finally {
      setQrGenerateLoading(false);
    }
  };

  const handleVerifyQr = async () => {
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
      const result = await validateDriverQr(API_BASE, {
        token: verifyToken,
        viajeId: verifyTripId,
      });
      setVerifyResult(result);

      const scannedToken = verifyToken.trim();
      const mappedPassStatus =
        result.status === 'VALIDO' || result.status === 'YA_CONSUMIDO'
          ? ('CONSUMIDO' as const)
          : result.status === 'REEMPLAZADO'
            ? ('REEMPLAZADO' as const)
            : result.status === 'EXPIRADO'
              ? ('EXPIRADO' as const)
              : null;

      if (mappedPassStatus) {
        setGeneratedQr((prev) =>
          prev && prev.token === scannedToken ? { ...prev, estado: mappedPassStatus } : prev,
        );
        setQrHistory((prev) =>
          prev.map((item) =>
            item.token === scannedToken ? { ...item, estado: mappedPassStatus } : item,
          ),
        );
      }
    } catch {
      setVerifyResult({
        status: 'ERROR',
        badgeLabel: 'Sin conexión',
        title: 'Error de red',
        detail: 'No se pudo conectar con el servidor backend en POST /api/v1/qr/validaciones.',
      });
    } finally {
      setVerifyLoading(false);
    }
  };

  const getQrVisualStyle = (status: QrVisualStatus) => {
    switch (status) {
      case 'VALIDO':
        return {
          color: '#10b981',
          bg: 'rgba(16, 185, 129, 0.12)',
          border: '#10b981',
          badgeClass: 'badge-success',
        };
      case 'EXPIRADO':
      case 'REEMPLAZADO':
        return {
          color: '#f59e0b',
          bg: 'rgba(245, 158, 11, 0.12)',
          border: '#f59e0b',
          badgeClass: 'badge-warning',
        };
      case 'YA_CONSUMIDO':
      case 'NO_ENCONTRADO':
      case 'VIAJE_INVALIDO':
      case 'ERROR':
      default:
        return {
          color: '#ef4444',
          bg: 'rgba(239, 68, 68, 0.12)',
          border: '#ef4444',
          badgeClass: 'badge-danger',
        };
    }
  };

  // ─── Simulador de Eventos Oficiales (POST /api/v1/eventos) ───────────────────
  const handleDispatchOfficialEvent = async (submission: React.FormEvent<HTMLFormElement>, mod: SimulatorModule) => {
    submission.preventDefault();
    const eventoId = createSimulatorId();
    const ocurridoEn = new Date().toISOString();

    let eventPayload: SimulatorPayload;

    if (mod === 'M5') {
      const viajeId = simM5TripRequest.viajeId.trim() || createSimulatorId();
      eventPayload = {
        eventoId,
        tipo: simM5TripRequest.tipoEvento,
        origen: 'M5',
        ocurridoEn,
        viajeId,
        destinatarios: [
          {
            usuarioId: simM5TripRequest.passengerId,
            rol: 'CLIENTE',
            email: simM5TripRequest.passengerEmail,
            canalesPreferidos: ['EMAIL'],
          },
        ],
        detalle: {
          origen: simM5TripRequest.origin,
          destino: simM5TripRequest.destination,
          tipoVehiculo: simM5TripRequest.vehicleType,
          importe: {
            monto: simM5TripRequest.estimatedFare,
            moneda: 'ARS',
          },
        },
      };
    } else if (mod === 'M6') {
      const viajeId = simTripCompleted.tripId.trim() || createSimulatorId();
      eventPayload = {
        eventoId,
        tipo: simTripCompleted.tipoEvento,
        origen: 'M6',
        ocurridoEn,
        viajeId,
        destinatarios: [
          {
            usuarioId: simTripCompleted.passengerId,
            rol: 'CLIENTE',
            email: simTripCompleted.passengerEmail,
            canalesPreferidos: ['EMAIL'],
          },
        ],
        detalle: {
          origen: simTripCompleted.origin,
          destino: simTripCompleted.destination,
          motivo: `Conductor asignado: ${simTripCompleted.driverName}`,
          importe: {
            monto: simTripCompleted.fare,
            moneda: 'ARS',
          },
        },
      };
    } else if (mod === 'M7') {
      const pagoId = simPayment.paymentId.trim() || createSimulatorId();
      const viajeId = simPayment.tripId.trim() || createSimulatorId();
      eventPayload = {
        eventoId,
        tipo: simPayment.tipoEvento,
        origen: 'M7',
        ocurridoEn,
        pagoId,
        viajeId,
        destinatarios: [
          {
            usuarioId: simPayment.userId,
            rol: 'CLIENTE',
            email: simPayment.userEmail,
            canalesPreferidos: ['EMAIL'],
          },
        ],
        detalle: {
          motivo: `Acreditación de pago por ${simPayment.paymentMethod}`,
          importe: {
            monto: simPayment.amount,
            moneda: 'ARS',
          },
        },
      };
    } else {
      const reservaId = simReservation.reservationId.trim() || createSimulatorId();
      const [hours, minutes] = simReservation.scheduledTime.split(':').map(Number);
      const scheduledDate = new Date();
      scheduledDate.setDate(scheduledDate.getDate() + 1);
      scheduledDate.setHours(hours, minutes, 0, 0);
      eventPayload = {
        eventoId,
        tipo: simReservation.tipoEvento,
        origen: 'M9',
        ocurridoEn,
        reservaId,
        destinatarios: [
          {
            usuarioId: simReservation.passengerId,
            rol: 'CLIENTE',
            email: simReservation.passengerEmail,
            canalesPreferidos: ['EMAIL'],
          },
        ],
        detalle: {
          origen: simReservation.origin,
          destino: simReservation.destination,
          fechaProgramada: scheduledDate.toISOString(),
          zonaHoraria: Intl.DateTimeFormat().resolvedOptions().timeZone,
          motivo: `Horario programado: ${simReservation.scheduledTime}`,
          importe: {
            monto: simReservation.estimatedFare,
            moneda: 'ARS',
          },
        },
      };
    }

    const emitsReceipt = ['VIAJE_FINALIZADO', 'PAGO_CAPTURADO', 'REINTEGRO_REGISTRADO']
      .includes(eventPayload.tipo);
    const event: SimulationResult = {
      eventoId,
      module: mod,
      eventType: eventPayload.tipo,
      referenceId: eventPayload.pagoId ?? eventPayload.reservaId ?? eventPayload.viajeId ?? '',
      tripId: eventPayload.viajeId,
      receiptTripId: emitsReceipt ? eventPayload.viajeId : undefined,
      recipient: eventPayload.destinatarios[0].email,
      timestamp: new Date().toLocaleTimeString(),
      checking: false,
    };
    const update = (changes: Partial<SimulationResult>) => {
      setSimulationLog(previous => previous.map(entry =>
        entry.eventoId === eventoId ? { ...entry, ...changes } : entry,
      ));
    };
    setSimulationLog(previous => [event, ...previous]);
    setSubmittingEvent(true);
    try {
      const response = await authenticatedFetch(API_BASE, `${API_BASE}/eventos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(eventPayload),
        signal: AbortSignal.timeout(60_000),
      }, 'SERVICIO');
      const data = await response.json().catch(() => null);
      if (response.status !== 202) {
        update({
          status: response.status,
          error: data?.detail || data?.message || 'El backend rechazó el evento.',
        });
        return;
      }
      update({ status: response.status, recibidoEn: data?.recibidoEn, checking: true });
      if (event.receiptTripId) {
        setDownloadTripId(event.receiptTripId);
        setResendTripId(event.receiptTripId);
      }
      void trackSimulation(API_BASE, event, update, () => getBearerToken(API_BASE, 'OPERADOR'));
    } catch {
      update({ error: 'No se recibió respuesta del backend.' });
    } finally {
      setSubmittingEvent(false);
    }
  };

  return (
    <div className="app-container">
      {/* ─── NAVEGACIÓN MÓVIL: BACKDROP Y DRAWER (< 768px) ──────────────── */}
      {mobileMenuOpen && (
        <div
          role="presentation"
          aria-hidden="true"
          className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-40 md:hidden transition-opacity duration-300"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      <aside
        id="mobile-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Menú de navegación móvil"
        className={`fixed inset-y-0 left-0 w-72 sm:w-80 bg-slate-900 border-r border-white/10 z-50 p-5 flex flex-col justify-between shadow-2xl md:hidden overflow-y-auto transition-transform duration-300 ease-in-out ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex flex-col gap-6">
          <div className="flex items-center justify-between pb-4 border-b border-white/10">
            <div className="flex items-center gap-3">
              <div className="brand-logo" style={{ width: '38px', height: '38px', fontSize: '16px' }}>M8</div>
              <div>
                <h1 className="text-base font-bold text-white leading-tight">MÓDULO 8</h1>
                <p className="text-[11px] text-slate-400 uppercase tracking-wider">Centro de Control</p>
              </div>
            </div>
            <button
              type="button"
              aria-label="Cerrar menú móvil"
              onClick={() => setMobileMenuOpen(false)}
              className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            >
              <X size={20} />
            </button>
          </div>

          <nav className="flex flex-col gap-1.5" aria-label="Menú móvil">
            <button
              id="mobile-nav-overview"
              className={`nav-item ${activeTab === 'overview' ? 'active' : ''}`}
              onClick={() => { setActiveTab('overview'); setMobileMenuOpen(false); }}
            >
              <Layers size={18} />
              <span>Resumen General</span>
            </button>
            <button
              id="mobile-nav-tickets"
              className={`nav-item ${activeTab === 'tickets' ? 'active' : ''}`}
              onClick={() => { setActiveTab('tickets'); setMobileMenuOpen(false); }}
            >
              <LifeBuoy size={18} />
              <span>Soporte & Tickets (RF-8.7)</span>
            </button>
            <button
              id="mobile-nav-notifications"
              className={`nav-item ${activeTab === 'notifications' ? 'active' : ''}`}
              onClick={() => { setActiveTab('notifications'); setMobileMenuOpen(false); }}
            >
              <Bell size={18} />
              <span>Notificaciones (RF-8.1, 8.6)</span>
            </button>
            <button
              id="mobile-nav-documents"
              className={`nav-item ${activeTab === 'documents' ? 'active' : ''}`}
              onClick={() => { setActiveTab('documents'); setMobileMenuOpen(false); }}
            >
              <FileText size={18} />
              <span>Comprobantes PDF (RF-8.4, 8.5)</span>
            </button>
            <button
              id="mobile-nav-qr"
              className={`nav-item ${activeTab === 'qr' ? 'active' : ''}`}
              onClick={() => { setActiveTab('qr'); setMobileMenuOpen(false); }}
            >
              <QrCode size={18} />
              <span>Verificación QR (RF-8.3)</span>
            </button>
            <button
              id="mobile-nav-simulator"
              className={`nav-item ${activeTab === 'simulator' ? 'active' : ''}`}
              onClick={() => { setActiveTab('simulator'); setMobileMenuOpen(false); }}
            >
              <PlayCircle size={18} />
              <span>Simulador de Eventos</span>
            </button>
          </nav>
        </div>

        <div className="pt-4 border-t border-white/10 flex flex-col gap-2.5">
          <div className="status-pill w-full justify-center">
            <span
              className="status-dot"
              style={{
                backgroundColor: healthStatus?.status === 'ok' ? '#10b981' : '#f59e0b',
                boxShadow: `0 0 8px ${healthStatus?.status === 'ok' ? '#10b981' : '#f59e0b'}`,
              }}
            />
            <span>{healthStatus?.status === 'ok' ? 'API M8 Conectada' : 'Modo Demostración'}</span>
          </div>
          <a
            href="http://localhost:3000/api/docs"
            target="_blank"
            rel="noreferrer"
            className="btn btn-secondary w-full text-xs py-2 justify-center"
          >
            <ExternalLink size={14} /> Swagger OpenAPI
          </a>
          <a
            href="http://localhost:8025"
            target="_blank"
            rel="noreferrer"
            className="btn btn-secondary w-full text-xs py-2 justify-center"
          >
            <Mail size={14} /> Bandeja Mailpit
          </a>
        </div>
      </aside>

      {/* ─── SIDEBAR ESCRITORIO Y TABLET (>= 768px) ────────────────────────── */}
      <aside className="sidebar">
        <div className="brand-header">
          <div className="brand-logo" title="Módulo 8">M8</div>
          <div className="brand-text">
            <h1>Módulo 8</h1>
            <p>Grupo 10 · Software 2026</p>
          </div>
        </div>

        <nav className="nav-menu" aria-label="Navegación principal">
          <button
            id="nav-overview"
            title="Resumen General"
            className={`nav-item ${activeTab === 'overview' ? 'active' : ''}`}
            onClick={() => setActiveTab('overview')}
          >
            <Layers size={18} />
            <span>Resumen General</span>
          </button>
          <button
            id="nav-tickets"
            title="Soporte & Tickets (RF-8.7)"
            className={`nav-item ${activeTab === 'tickets' ? 'active' : ''}`}
            onClick={() => setActiveTab('tickets')}
          >
            <LifeBuoy size={18} />
            <span>Soporte & Tickets</span>
          </button>
          <button
            id="nav-notifications"
            title="Notificaciones (RF-8.1, 8.6)"
            className={`nav-item ${activeTab === 'notifications' ? 'active' : ''}`}
            onClick={() => setActiveTab('notifications')}
          >
            <Bell size={18} />
            <span>Notificaciones</span>
          </button>
          <button
            id="nav-documents"
            title="Comprobantes PDF (RF-8.4, 8.5)"
            className={`nav-item ${activeTab === 'documents' ? 'active' : ''}`}
            onClick={() => setActiveTab('documents')}
          >
            <FileText size={18} />
            <span>Comprobantes PDF</span>
          </button>
          <button
            id="nav-qr"
            title="Verificación QR (RF-8.3)"
            className={`nav-item ${activeTab === 'qr' ? 'active' : ''}`}
            onClick={() => setActiveTab('qr')}
          >
            <QrCode size={18} />
            <span>Verificación QR</span>
          </button>
          <button
            id="nav-simulator"
            title="Simulador de Eventos"
            className={`nav-item ${activeTab === 'simulator' ? 'active' : ''}`}
            onClick={() => setActiveTab('simulator')}
          >
            <PlayCircle size={18} />
            <span>Simulador Eventos</span>
          </button>
        </nav>

        <div className="sidebar-footer">
          <div className="status-pill" title={healthStatus?.status === 'ok' ? 'API M8 Conectada' : 'Modo Demostración'}>
            <span
              className="status-dot"
              style={{
                backgroundColor: healthStatus?.status === 'ok' ? '#10b981' : '#f59e0b',
                boxShadow: `0 0 8px ${healthStatus?.status === 'ok' ? '#10b981' : '#f59e0b'}`,
              }}
            />
            <span>{healthStatus?.status === 'ok' ? 'API M8 Conectada' : 'Demostración'}</span>
          </div>
          <a
            href="http://localhost:3000/api/docs"
            target="_blank"
            rel="noreferrer"
            title="Documentación Swagger OpenAPI"
            className="btn btn-secondary"
            style={{ fontSize: '12px', padding: '6px 12px', textDecoration: 'none' }}
          >
            <ExternalLink size={14} /> <span>OpenAPI</span>
          </a>
          <a
            href="http://localhost:8025"
            target="_blank"
            rel="noreferrer"
            title="Bandeja de Correo Mailpit"
            className="btn btn-secondary"
            style={{ fontSize: '12px', padding: '6px 12px', textDecoration: 'none' }}
          >
            <Mail size={14} /> <span>Mailpit</span>
          </a>
        </div>
      </aside>

      <main className="main-content">
        <header className="top-bar">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <button
              type="button"
              id="btn-mobile-menu"
              aria-label={mobileMenuOpen ? "Cerrar menú de navegación" : "Abrir menú de navegación"}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-drawer"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="p-2 -ml-1 rounded-xl border border-white/10 bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white md:hidden transition-colors"
            >
              {mobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
            </button>

            <div className="min-w-0">
              <h2 className="page-title truncate">
                {activeTab === 'overview' && 'Panel de Control - Módulo 8'}
                {activeTab === 'tickets' && 'Gestión de Tickets y Soporte (RF-8.7)'}
                {activeTab === 'notifications' && 'Notificaciones y Auditoría (RF-8.1, RF-8.6)'}
                {activeTab === 'documents' && 'Emisión y Descarga PDF (RF-8.4, RF-8.5)'}
                {activeTab === 'qr' && 'Generador y Escáner QR (RF-8.3)'}
                {activeTab === 'simulator' && 'Emulador de Eventos (M5, M6, M7, M9)'}
              </h2>
            </div>
          </div>

          <div className="top-bar-actions shrink-0">
            <span className="text-xs text-slate-400 hidden sm:inline">Plataforma de Movilidad Urbana</span>
            <div className="md:hidden">
              <span
                className="inline-block w-2.5 h-2.5 rounded-full"
                style={{
                  backgroundColor: healthStatus?.status === 'ok' ? '#10b981' : '#f59e0b',
                  boxShadow: `0 0 8px ${healthStatus?.status === 'ok' ? '#10b981' : '#f59e0b'}`,
                }}
                title={healthStatus?.status === 'ok' ? 'API M8 Conectada' : 'Modo Demostración'}
              />
            </div>
          </div>
        </header>

        <div className="content-body">
          {/* ─── TAB: OVERVIEW ─────────────────────────────────────────────────── */}
          {activeTab === 'overview' && (
            <>
              <div className="stats-grid">
                <div className="glass-card stat-item">
                  <span className="stat-label">Tickets en Supabase</span>
                  <span className="stat-value" style={{ color: '#6366f1' }}>{tickets.length}</span>
                </div>
                <div className="glass-card stat-item">
                  <span className="stat-label">Notificaciones Registradas</span>
                  <span className="stat-value" style={{ color: '#10b981' }}>{notifications.length}</span>
                </div>
                <div className="glass-card stat-item">
                  <span className="stat-label">Estado de la Base de Datos</span>
                  <span className="stat-value" style={{ color: '#38bdf8', fontSize: '18px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Database size={20} /> Supabase PostgreSQL
                  </span>
                </div>
                <div className="glass-card stat-item">
                  <span className="stat-label">Consumo Seguro de QR</span>
                  <span className="stat-value" style={{ color: '#d946ef' }}>TTL 300s (Redis)</span>
                </div>
              </div>

              <div className="glass-card">
                <h3 style={{ marginBottom: '12px', fontSize: '18px' }}>Arquitectura Hexagonal del Módulo 8</h3>
                <p style={{ color: '#9ca3af', fontSize: '14px', lineHeight: '1.6' }}>
                  El microservicio implementa arquitectura hexagonal desacoplando el núcleo de dominio de la infraestructura (Prisma ORM sobre Supabase Cloud, Redis 7 para atomicidad de QR de un solo uso, RabbitMQ para eventos de fin de viaje y reservas, y Nodemailer sobre Mailpit para entrega de comprobantes oficiales con PDF vectorial).
                </p>
                <div className="flex flex-wrap gap-2.5 sm:gap-3 mt-4">
                  <button className="btn btn-primary" onClick={() => setActiveTab('simulator')}>
                    <PlayCircle size={16} /> Probar Simulador de Eventos
                  </button>
                  <button className="btn btn-secondary" onClick={() => setActiveTab('documents')}>
                    <FileText size={16} /> Comprobantes y Descarga PDF
                  </button>
                  <button className="btn btn-secondary" onClick={() => setActiveTab('tickets')}>
                    <LifeBuoy size={16} /> Ver Tickets en Vivo
                  </button>
                  <a
                    href="http://localhost:8025"
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-secondary"
                    style={{ textDecoration: 'none' }}
                  >
                    <Mail size={16} /> Ver Bandeja SMTP Mailpit
                  </a>
                </div>
              </div>

              <div className="glass-card">
                <h3 style={{ marginBottom: '16px', fontSize: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Layers size={18} /> Componentes de Infraestructura y Persistencia (RNF-04 / RNF-05)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                  <div style={{ padding: '12px', background: 'rgba(0,0,0,0.2)', borderRadius: '8px' }}>
                    <div style={{ fontSize: '12px', color: '#9ca3af' }}>PostgreSQL Cloud</div>
                    <div style={{ fontWeight: 600, color: '#10b981', marginTop: '4px' }}>Supabase Conectado</div>
                    <div style={{ fontSize: '11px', color: '#6b7280' }}>5 Tablas Sincronizadas</div>
                  </div>
                  <div style={{ padding: '12px', background: 'rgba(0,0,0,0.2)', borderRadius: '8px' }}>
                    <div style={{ fontSize: '12px', color: '#9ca3af' }}>Caché Efímero & TTL</div>
                    <div style={{ fontWeight: 600, color: '#10b981', marginTop: '4px' }}>Redis 7 Activo (6379)</div>
                    <div style={{ fontSize: '11px', color: '#6b7280' }}>getDel Atómico (RNF-08)</div>
                  </div>
                  <div style={{ padding: '12px', background: 'rgba(0,0,0,0.2)', borderRadius: '8px' }}>
                    <div style={{ fontSize: '12px', color: '#9ca3af' }}>Broker de Mensajería</div>
                    <div style={{ fontWeight: 600, color: '#10b981', marginTop: '4px' }}>RabbitMQ 3 (5672)</div>
                    <div style={{ fontSize: '11px', color: '#6b7280' }}>Cola m8_notifications_queue</div>
                  </div>
                  <div style={{ padding: '12px', background: 'rgba(0,0,0,0.2)', borderRadius: '8px' }}>
                    <div style={{ fontSize: '12px', color: '#9ca3af' }}>Servidor SMTP de Pruebas</div>
                    <div style={{ fontWeight: 600, color: '#10b981', marginTop: '4px' }}>Mailpit (1025 / 8025)</div>
                    <div style={{ fontSize: '11px', color: '#6b7280' }}>Recepción con PDFs adjuntos</div>
                  </div>
                </div>
              </div>
            </>
          )}

          {/* ─── TAB: TICKETS (RF-8.7 / RNF-15: BACKOFFICE DE OPERADORES) ─────── */}
          {activeTab === 'tickets' && (
            <TicketsBackoffice apiBase={API_BASE} />
          )}

          {/* ─── TAB: NOTIFICACIONES (RF-8.1, RF-8.6) ───────────────────────────── */}
          {activeTab === 'notifications' && (
            <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-6 w-full min-w-0">
              <div className="glass-card min-w-0">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                  <h3 style={{ fontSize: '18px' }}>Auditoría y Logs de Envíos en Supabase ({notifications.length})</h3>
                  <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                    <select
                      className="form-select flex-1 sm:flex-initial"
                      style={{ padding: '6px 10px', fontSize: '12px' }}
                      value={notifFilterStatus}
                      onChange={(e) => setNotifFilterStatus(e.target.value)}
                    >
                      <option value="ALL">Todos los Estados</option>
                      <option value="SENT">SENT (Exitosos)</option>
                      <option value="FAILED">FAILED (Fallidos)</option>
                      <option value="PENDING">PENDING</option>
                    </select>
                    <input
                      className="form-input flex-1 sm:w-40 sm:flex-initial"
                      placeholder="Filtrar por Destinatario..."
                      style={{ padding: '6px 10px', fontSize: '12px' }}
                      value={notifFilterRecipient}
                      onChange={(e) => setNotifFilterRecipient(e.target.value)}
                    />
                    <button className="btn btn-secondary btn-sm" onClick={fetchNotifications} aria-label="Refrescar notificaciones">
                      <RefreshCw size={14} className={loadingNotifs ? 'spin' : ''} />
                    </button>
                  </div>
                </div>

                <div className="table-container">
                  <table className="custom-table">
                    <thead>
                      <tr>
                        <th>Canal</th>
                        <th>Destinatario</th>
                        <th>Asunto & Contenido</th>
                        <th>Ref</th>
                        <th>Estado</th>
                        <th>Reintentos</th>
                        <th>Fecha</th>
                      </tr>
                    </thead>
                    <tbody>
                      {notifications.length === 0 ? (
                        <tr>
                          <td colSpan={7} style={{ textAlign: 'center', color: '#6b7280', padding: '24px' }}>
                            {loadingNotifs ? 'Cargando registros...' : 'No hay registros de notificaciones con estos filtros.'}
                          </td>
                        </tr>
                      ) : (
                        notifications.map((n) => (
                          <tr key={n.id}>
                            <td>
                              <span className="badge badge-info">{n.channel}</span>
                            </td>
                            <td style={{ fontWeight: 500, fontSize: '13px' }}>{n.recipient}</td>
                            <td>
                              <div style={{ fontWeight: 600 }}>{n.subject}</div>
                              <div style={{ fontSize: '12px', color: '#9ca3af', maxWidth: '280px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {n.content}
                              </div>
                            </td>
                            <td>
                              {n.referenceId ? (
                                <span className="badge badge-secondary" style={{ fontSize: '10px' }}>
                                  {n.referenceType || 'REF'}: {n.referenceId}
                                </span>
                              ) : (
                                <span style={{ color: '#6b7280', fontSize: '11px' }}>-</span>
                              )}
                            </td>
                            <td>
                              <span className={`badge ${n.status === 'SENT' ? 'badge-success' : n.status === 'FAILED' ? 'badge-danger' : 'badge-warning'}`}>
                                {n.status}
                              </span>
                            </td>
                            <td style={{ textAlign: 'center', fontSize: '12px', color: n.retryCount > 0 ? '#f59e0b' : '#9ca3af' }}>
                              {n.retryCount || 0}
                            </td>
                            <td style={{ color: '#9ca3af', fontSize: '11px' }}>
                              {new Date(n.createdAt).toLocaleTimeString()}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="glass-card">
                <h3 style={{ marginBottom: '16px', fontSize: '18px' }}>Enviar Notificación (RF-8.1)</h3>
                {directNotifMsg && (
                  <div
                    style={{
                      marginBottom: '14px',
                      padding: '10px 14px',
                      borderRadius: '8px',
                      background: directNotifMsg.type === 'success' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                      color: directNotifMsg.type === 'success' ? '#10b981' : '#ef4444',
                      fontSize: '13px',
                    }}
                  >
                    {directNotifMsg.text}
                  </div>
                )}
                <form onSubmit={handleSendDirectNotification} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <div className="form-group">
                    <label className="form-label">Canal</label>
                    <select
                      className="form-select"
                      value={directNotif.channel}
                      onChange={(e) => setDirectNotif({ ...directNotif, channel: e.target.value })}
                    >
                      <option value="EMAIL">Email (Nodemailer / Mailpit)</option>
                      <option value="PUSH">Push Notification</option>
                      <option value="SMS">SMS Gateway</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Destinatario (Email)</label>
                    <input
                      className="form-input"
                      type="email"
                      required
                      placeholder="pasajero@ejemplo.com"
                      value={directNotif.recipient}
                      onChange={(e) => setDirectNotif({ ...directNotif, recipient: e.target.value })}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Asunto</label>
                    <input
                      className="form-input"
                      required
                      placeholder="Ej. Conductor en camino"
                      value={directNotif.subject}
                      onChange={(e) => setDirectNotif({ ...directNotif, subject: e.target.value })}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Mensaje / Contenido</label>
                    <textarea
                      className="form-textarea"
                      rows={3}
                      required
                      placeholder="El vehículo Toyota Corolla arribará en 3 minutos..."
                      value={directNotif.content}
                      onChange={(e) => setDirectNotif({ ...directNotif, content: e.target.value })}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">ID de Referencia (Opcional)</label>
                    <input
                      className="form-input"
                      placeholder="trip-1234 / res-567"
                      value={directNotif.referenceId}
                      onChange={(e) => setDirectNotif({ ...directNotif, referenceId: e.target.value })}
                    />
                  </div>
                  <button type="submit" className="btn btn-primary" style={{ marginTop: '8px' }}>
                    <Send size={16} /> Despachar Notificación
                  </button>
                </form>
              </div>
            </div>
          )}

          {/* ─── TAB: COMPROBANTES Y PDF (RF-8.4, RF-8.5) ───────────────────────── */}
          {activeTab === 'documents' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 w-full min-w-0">
              <div className="glass-card min-w-0">
                <h3 style={{ marginBottom: '16px', fontSize: '18px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <FileText size={18} /> Registrar Comprobante de Viaje (RF-8.4)
                </h3>
                <p style={{ color: '#9ca3af', fontSize: '13px', marginBottom: '16px' }}>
                  Persiste los metadatos del viaje en PostgreSQL Supabase con idempotencia por tripId. El PDF se genera bajo demanda vectorialmente al descargar.
                </p>
                <form onSubmit={handleRegisterReceipt} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="form-group">
                      <label className="form-label">ID del Viaje (tripId)</label>
                      <input
                        className="form-input"
                        required
                        value={receiptTripId}
                        onChange={(e) => setReceiptTripId(e.target.value)}
                      />
                    </div>
                    <div className="form-group">
                      <label className="form-label">ID del Pasajero</label>
                      <input
                        className="form-input"
                        required
                        value={receiptPassengerId}
                        onChange={(e) => setReceiptPassengerId(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="form-group">
                    <label className="form-label">Email del Pasajero</label>
                    <input
                      className="form-input"
                      type="email"
                      required
                      value={receiptEmail}
                      onChange={(e) => setReceiptEmail(e.target.value)}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="form-group">
                      <label className="form-label">Importe Total (ARS)</label>
                      <input
                        className="form-input"
                        type="number"
                        step="0.01"
                        required
                        value={receiptAmount}
                        onChange={(e) => setReceiptAmount(e.target.value)}
                      />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Conductor Asignado</label>
                      <input
                        className="form-input"
                        value={receiptDriver}
                        onChange={(e) => setReceiptDriver(e.target.value)}
                      />
                    </div>
                  </div>

                  <button type="submit" className="btn btn-primary" style={{ marginTop: '8px' }}>
                    <CheckCircle size={16} /> Emitir Comprobante (POST)
                  </button>

                  {receiptRegisterResult && (
                    <div
                      style={{
                        marginTop: '12px',
                        padding: '12px',
                        borderRadius: '8px',
                        background: receiptRegisterResult.success ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                        border: `1px solid ${receiptRegisterResult.success ? '#10b981' : '#ef4444'}`,
                      }}
                    >
                      {receiptRegisterResult.success ? (
                        <div>
                          <div style={{ fontWeight: 600, color: '#10b981' }}>Comprobante Registrado:</div>
                          <div style={{ fontFamily: 'monospace', marginTop: '4px', fontSize: '13px' }}>
                            Código: <strong>{receiptRegisterResult.data.receiptCode}</strong>
                          </div>
                          <div style={{ fontSize: '12px', color: '#9ca3af', marginTop: '2px' }}>
                            Viaje: {receiptRegisterResult.data.tripId} | Emisión: {new Date(receiptRegisterResult.data.issuedAt).toLocaleString()}
                          </div>
                        </div>
                      ) : (
                        <div style={{ color: '#ef4444', fontSize: '13px' }}>{receiptRegisterResult.message}</div>
                      )}
                    </div>
                  )}
                </form>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
                {/* Descarga directa de PDF */}
                <div className="glass-card min-w-0">
                  <h3 style={{ marginBottom: '14px', fontSize: '18px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Download size={18} /> Descargar PDF Oficial (RF-8.4)
                  </h3>
                  <p style={{ color: '#9ca3af', fontSize: '13px', marginBottom: '14px' }}>
                    Genera bajo demanda el archivo binario PDF mediante el adaptador vectorial PDFKit y lo descarga en el navegador.
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2.5 sm:gap-3">
                    <input
                      className="form-input"
                      placeholder="Ingresá el tripId del comprobante"
                      value={downloadTripId}
                      onChange={(e) => setDownloadTripId(e.target.value)}
                    />
                    <button
                      className="btn btn-secondary shrink-0"
                      onClick={() => handleDownloadPdf(downloadTripId)}
                    >
                      <Download size={16} /> Descargar PDF
                    </button>
                  </div>
                </div>

                {/* Reenvío por Correo */}
                <div className="glass-card min-w-0">
                  <h3 style={{ marginBottom: '14px', fontSize: '18px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Mail size={18} /> Reenviar Comprobante con PDF Adjunto (RF-8.5)
                  </h3>
                  <p style={{ color: '#9ca3af', fontSize: '13px', marginBottom: '14px' }}>
                    Regenera el PDF con la fecha y código originales y lo despacha como archivo adjunto al correo indicado a través de Nodemailer / Mailpit.
                  </p>
                  <form onSubmit={handleResendReceipt} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
                      <div className="form-group">
                        <label className="form-label">ID del Viaje</label>
                        <input
                          className="form-input"
                          required
                          value={resendTripId}
                          onChange={(e) => setResendTripId(e.target.value)}
                        />
                      </div>
                      <div className="form-group">
                        <label className="form-label">Email de Destino</label>
                        <input
                          className="form-input"
                          type="email"
                          required
                          value={resendEmail}
                          onChange={(e) => setResendEmail(e.target.value)}
                        />
                      </div>
                    </div>
                    <button type="submit" className="btn btn-primary" disabled={resendLoading}>
                      <Send size={16} /> {resendLoading ? 'Enviando correo...' : 'Reenviar Comprobante por Email'}
                    </button>
                  </form>

                  {resendResult && (
                    <div
                      style={{
                        marginTop: '14px',
                        padding: '12px',
                        borderRadius: '8px',
                        background: resendResult.success ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                        border: `1px solid ${resendResult.success ? '#10b981' : '#ef4444'}`,
                        color: resendResult.success ? '#10b981' : '#ef4444',
                        fontSize: '13px',
                      }}
                    >
                      {resendResult.message}
                      {resendResult.success && (
                        <div style={{ marginTop: '8px' }}>
                          <a
                            href="http://localhost:8025"
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: '#38bdf8', textDecoration: 'underline', fontSize: '12px' }}
                          >
                            Abrir Mailpit para ver el correo con el PDF adjunto &rarr;
                          </a>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ─── TAB: QR (RF-8.3, RNF-08, RNF-15) ───────────────────────────────── */}
          {activeTab === 'qr' && (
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

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    <div className="form-group">
                      <label className="form-label">ID del Viaje (viajeId)</label>
                      <input
                        id="input-qr-trip"
                        className="form-input"
                        value={qrTripId}
                        onChange={(e) => setQrTripId(e.target.value)}
                      />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                      <div className="form-group">
                        <label className="form-label">ID del Cliente (clienteId)</label>
                        <input
                          id="input-qr-client"
                          className="form-input"
                          value={qrPassengerId}
                          onChange={(e) => setQrPassengerId(e.target.value)}
                        />
                      </div>
                      <div className="form-group">
                        <label className="form-label">Validez TTL (segundos)</label>
                        <input
                          id="input-qr-ttl"
                          type="number"
                          min={5}
                          className="form-input"
                          value={qrTtlSeconds}
                          onChange={(e) => setQrTtlSeconds(Number(e.target.value))}
                        />
                      </div>
                    </div>

                    <button
                      id="btn-generate-qr"
                      className="btn btn-primary"
                      onClick={handleGenerateQr}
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
                          <span
                            className={`badge ${
                              generatedQr.estado === 'VIGENTE'
                                ? 'badge-success'
                                : generatedQr.estado === 'REEMPLAZADO' || generatedQr.estado === 'EXPIRADO'
                                  ? 'badge-warning'
                                  : 'badge-danger'
                            }`}
                          >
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
                          Tokens recientes de la sesión (útil para probar Reemplazado / Ya Consumido):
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
                                  className={`badge ${
                                    item.estado === 'VIGENTE'
                                      ? 'badge-success'
                                      : item.estado === 'REEMPLAZADO' || item.estado === 'EXPIRADO'
                                        ? 'badge-warning'
                                        : 'badge-danger'
                                  }`}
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
                  </div>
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
                    Simula el escaneo del QR del pasajero antes de iniciar el viaje. Consume el token de forma atómica y refleja los estados reales del backend (<strong>Válido</strong>, <strong>Expirado</strong>, <strong>Reemplazado</strong>, <strong>Ya Consumido</strong> y <strong>404</strong>).
                  </p>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    <div className="form-group">
                      <label className="form-label">ID del Viaje del Conductor (viajeId)</label>
                      <input
                        id="input-verify-trip"
                        className="form-input"
                        placeholder="Ej. trip-qr-3021"
                        value={verifyTripId}
                        onChange={(e) => setVerifyTripId(e.target.value)}
                      />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Token del QR Escaneado</label>
                      <input
                        id="input-verify-token"
                        className="form-input"
                        placeholder="Pegá o cargá el token escaneado..."
                        value={verifyToken}
                        onChange={(e) => setVerifyToken(e.target.value)}
                      />
                    </div>

                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        id="btn-verify-qr"
                        className="btn btn-primary"
                        style={{ flex: 1 }}
                        onClick={handleVerifyQr}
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
                              <span>Consumido: <code style={{ color: '#10b981' }}>{new Date(verifyResult.usadoEn).toLocaleTimeString()}</code></span>
                            )}
                            {verifyResult.errorType && (
                              <span>Contrato RFC 9457: <code style={{ color: visual.color }}>{verifyResult.errorType}</code></span>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    <div style={{ marginTop: '6px', padding: '12px 14px', borderRadius: '10px', background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border-color)' }}>
                      <div style={{ fontSize: '12px', fontWeight: 600, color: '#9ca3af', marginBottom: '8px' }}>
                        Estados visuales contemplados:
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                        <span className="badge badge-success">Válido · HTTP 200</span>
                        <span className="badge badge-warning">Expirado · HTTP 422</span>
                        <span className="badge badge-warning">Reemplazado · HTTP 409</span>
                        <span className="badge badge-danger">Ya Consumido · HTTP 409</span>
                        <span className="badge badge-danger">No Encontrado · HTTP 404</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ─── TAB: SIMULADOR (M5, M6, M7, M9 - RF-8.8, RNF-15) ───────────────── */}
          {activeTab === 'simulator' && (
            <div className="glass-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '16px', marginBottom: '16px' }}>
                <div>
                  <h3 style={{ marginBottom: '6px', fontSize: '18px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <PlayCircle size={20} color="#6366f1" />
                    Emulador y Simulador de Eventos Oficiales (POST /api/v1/eventos)
                  </h3>
                  <p style={{ color: '#9ca3af', fontSize: '13px', margin: 0 }}>
                    Enviá eventos de M5, M6, M7 y M9 y consultá la respuesta HTTP, el comprobante y el estado del correo.
                  </p>
                </div>
              </div>

              {/* ─── BANNER ACCESO DIRECTO MAILPIT (LOCALHOST:8025) ─── */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 sm:p-5 rounded-xl border border-sky-500/30 bg-gradient-to-r from-sky-500/10 to-indigo-500/10 mb-6">
                <div>
                  <div className="flex items-center gap-2 text-slate-100 font-semibold text-sm">
                    <Mail size={18} className="text-sky-400" />
                    Bandeja Local de Correos (Mailpit)
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    Consultá los correos de la simulación en el buzón local.
                  </div>
                </div>
                <a
                  id="btn-open-mailpit"
                  href="http://localhost:8025"
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-primary text-xs sm:text-sm py-2 px-3 sm:px-4 shrink-0"
                  style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '8px' }}
                >
                  <Mail size={15} /> Abrir Mailpit (localhost:8025) <ExternalLink size={14} />
                </a>
              </div>

              {/* ─── VISUALIZACIÓN EN TIEMPO REAL: RESPUESTA HTTP 202 ACCEPTED ─── */}
              <div aria-live="polite">
                {lastEventResponse && (
                  <div
                    style={{
                      marginBottom: '24px',
                      padding: '18px 20px',
                      borderRadius: '12px',
                      border: `1px solid ${lastEventResponse.error ? '#ef4444' : lastEventAccepted ? '#10b981' : 'var(--border-color)'}`,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <span
                          className={`badge ${lastEventResponse.error ? 'badge-danger' : lastEventAccepted ? 'badge-success' : 'badge-info'}`}
                          style={{ fontSize: '12px', padding: '4px 10px', fontWeight: 700 }}
                        >
                          {simulationStatus(lastEventResponse)}
                        </span>
                        <span style={{ fontWeight: 600, fontSize: '14px', color: '#f3f4f6' }}>
                          {lastEventAccepted ? 'Evento recibido' : lastEventResponse.error}
                        </span>
                      </div>
                      <span style={{ fontSize: '11px', color: '#9ca3af' }}>{lastEventResponse.timestamp}</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs text-slate-300">
                      <div>
                        <span style={{ color: '#9ca3af', display: 'block', marginBottom: '2px' }}>ID de Idempotencia (eventoId):</span>
                        <code style={{ background: 'rgba(0,0,0,0.3)', padding: '2px 6px', borderRadius: '4px', fontSize: '11px', color: '#38bdf8' }}>
                          {lastEventResponse.eventoId}
                        </code>
                      </div>
                      <div>
                        <span style={{ color: '#9ca3af', display: 'block', marginBottom: '2px' }}>Módulo & Tipo de Hito:</span>
                        <span className="badge badge-info" style={{ marginRight: '6px' }}>{lastEventResponse.module}</span>
                        <strong style={{ color: '#f3f4f6' }}>{lastEventResponse.eventType}</strong>
                      </div>
                      <div>
                        <span style={{ color: '#9ca3af', display: 'block', marginBottom: '2px' }}>Referencia Asociada:</span>
                        <span>#{lastEventResponse.referenceId}</span>
                      </div>
                      <div>
                        <span style={{ color: '#9ca3af', display: 'block', marginBottom: '2px' }}>Destinatario</span>
                        <span>{lastEventResponse.recipient}</span>
                      </div>
                    </div>

                    {lastEventAccepted && (
                      <div style={{ marginTop: '12px', fontSize: '13px', display: 'grid', gap: '6px' }}>
                        {lastEventResponse.recibidoEn && (
                          <div>Recibido por M8 el <time dateTime={lastEventResponse.recibidoEn}>
                            {new Date(lastEventResponse.recibidoEn).toLocaleString()}
                          </time></div>
                        )}
                        <SimulationEffects event={lastEventResponse} />
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* ─── FORMULARIOS INTERACTIVOS POR MÓDULO (M5, M6, M7, M9) ─── */}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-5 mb-6 w-full min-w-0">
                {/* ── M5: Solicitud de Viaje ── */}
                <form onSubmit={event => void handleDispatchOfficialEvent(event, 'M5')} style={{ padding: '16px', background: 'rgba(0,0,0,0.2)', borderRadius: '12px', border: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                  <div>
                    <div style={{ fontWeight: 600, color: '#38bdf8', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Car size={16} /> M5: Solicitud de Viaje
                    </div>
                    <p style={{ fontSize: '12px', color: '#9ca3af', marginBottom: '12px' }}>
                      Informa la solicitud inicial o asignación de móvil a un pasajero (RF-8.1).
                    </p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '9px' }}>
                      <div className="form-group">
                        <label htmlFor="sim-m5-tipo-de-evento" className="form-label" style={{ fontSize: '11px' }}>Tipo de Evento</label>
                        <select
                          id="sim-m5-tipo-de-evento"
                          className="form-select"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simM5TripRequest.tipoEvento}
                          onChange={(e) => setSimM5TripRequest({ ...simM5TripRequest, tipoEvento: e.target.value })}
                        >
                          <option value="VIAJE_SOLICITADO">VIAJE_SOLICITADO</option>
                          <option value="VIAJE_ASIGNADO">VIAJE_ASIGNADO</option>
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m5-id-de-viaje" className="form-label" style={{ fontSize: '11px' }}>ID de Viaje</label>
                        <input
                          id="sim-m5-id-de-viaje"
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simM5TripRequest.viajeId}
                          onChange={(e) => setSimM5TripRequest({ ...simM5TripRequest, viajeId: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m5-email-pasajero" className="form-label" style={{ fontSize: '11px' }}>Email Pasajero</label>
                        <input
                          id="sim-m5-email-pasajero"
                          type="email"
                          required
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simM5TripRequest.passengerEmail}
                          onChange={(e) => setSimM5TripRequest({ ...simM5TripRequest, passengerEmail: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m5-origen" className="form-label" style={{ fontSize: '11px' }}>Origen</label>
                        <input
                          id="sim-m5-origen"
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simM5TripRequest.origin}
                          onChange={(e) => setSimM5TripRequest({ ...simM5TripRequest, origin: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m5-destino" className="form-label" style={{ fontSize: '11px' }}>Destino</label>
                        <input
                          id="sim-m5-destino"
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simM5TripRequest.destination}
                          onChange={(e) => setSimM5TripRequest({ ...simM5TripRequest, destination: e.target.value })}
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div className="form-group">
                          <label htmlFor="sim-m5-vehiculo" className="form-label" style={{ fontSize: '11px' }}>Vehículo</label>
                          <select
                            id="sim-m5-vehiculo"
                            className="form-select"
                            style={{ padding: '5px 8px', fontSize: '12px' }}
                            value={simM5TripRequest.vehicleType}
                            onChange={(e) => setSimM5TripRequest({ ...simM5TripRequest, vehicleType: e.target.value })}
                          >
                            <option value="AUTO">AUTO</option>
                            <option value="MOTO">MOTO</option>
                          </select>
                        </div>
                        <div className="form-group">
                          <label htmlFor="sim-m5-estimado" className="form-label" style={{ fontSize: '11px' }}>Estimado ($)</label>
                          <input
                            id="sim-m5-estimado"
                            type="number"
                            min="0.01"
                            step="0.01"
                            required
                            className="form-input"
                            style={{ padding: '5px 8px', fontSize: '12px' }}
                            value={simM5TripRequest.estimatedFare}
                            onChange={(e) => setSimM5TripRequest({ ...simM5TripRequest, estimatedFare: Number(e.target.value) })}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                  <button
                    id="btn-simulate-m5"
                    className="btn btn-primary"
                    style={{ marginTop: '14px', width: '100%', fontSize: '13px' }}
                    type="submit"
                    disabled={submittingEvent}
                  >
                    <PlayCircle size={15} /> Disparar Evento M5
                  </button>
                </form>

                {/* ── M6: Viaje Finalizado ── */}
                <form onSubmit={event => void handleDispatchOfficialEvent(event, 'M6')} style={{ padding: '16px', background: 'rgba(0,0,0,0.2)', borderRadius: '12px', border: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                  <div>
                    <div style={{ fontWeight: 600, color: '#6366f1', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <PlayCircle size={16} /> M6: Viaje Finalizado
                    </div>
                    <p style={{ fontSize: '12px', color: '#9ca3af', marginBottom: '12px' }}>
                      Notifica cambios del viaje y registra un comprobante al finalizarlo.
                    </p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '9px' }}>
                      <div className="form-group">
                        <label htmlFor="sim-m6-tipo-de-evento" className="form-label" style={{ fontSize: '11px' }}>Tipo de Evento</label>
                        <select
                          id="sim-m6-tipo-de-evento"
                          className="form-select"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simTripCompleted.tipoEvento}
                          onChange={(e) => setSimTripCompleted({ ...simTripCompleted, tipoEvento: e.target.value })}
                        >
                          <option value="VIAJE_FINALIZADO">VIAJE_FINALIZADO</option>
                          <option value="VIAJE_ARRIBO_CONDUCTOR">VIAJE_ARRIBO_CONDUCTOR</option>
                          <option value="VIAJE_INICIADO">VIAJE_INICIADO</option>
                          <option value="VIAJE_CANCELADO">VIAJE_CANCELADO</option>
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m6-id-de-viaje-tripid" className="form-label" style={{ fontSize: '11px' }}>ID de Viaje (tripId)</label>
                        <input
                          id="sim-m6-id-de-viaje-tripid"
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simTripCompleted.tripId}
                          onChange={(e) => setSimTripCompleted({ ...simTripCompleted, tripId: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m6-email-pasajero" className="form-label" style={{ fontSize: '11px' }}>Email Pasajero</label>
                        <input
                          id="sim-m6-email-pasajero"
                          type="email"
                          required
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simTripCompleted.passengerEmail}
                          onChange={(e) => setSimTripCompleted({ ...simTripCompleted, passengerEmail: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m6-nombre-conductor" className="form-label" style={{ fontSize: '11px' }}>Nombre Conductor</label>
                        <input
                          id="sim-m6-nombre-conductor"
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simTripCompleted.driverName}
                          onChange={(e) => setSimTripCompleted({ ...simTripCompleted, driverName: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m6-tarifa-total-ars" className="form-label" style={{ fontSize: '11px' }}>Tarifa Total ($ ARS)</label>
                        <input
                          id="sim-m6-tarifa-total-ars"
                          type="number"
                          min="0.01"
                          step="0.01"
                          required
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simTripCompleted.fare}
                          onChange={(e) => setSimTripCompleted({ ...simTripCompleted, fare: Number(e.target.value) })}
                        />
                      </div>
                      <div className="form-group">
                        <label className="form-label" style={{ fontSize: '11px' }}>Origen y Destino</label>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            className="form-input"
                            style={{ padding: '5px 8px', fontSize: '12px' }}
                            placeholder="Origen"
                            value={simTripCompleted.origin}
                            onChange={(e) => setSimTripCompleted({ ...simTripCompleted, origin: e.target.value })}
                          />
                          <input
                            className="form-input"
                            style={{ padding: '5px 8px', fontSize: '12px' }}
                            placeholder="Destino"
                            value={simTripCompleted.destination}
                            onChange={(e) => setSimTripCompleted({ ...simTripCompleted, destination: e.target.value })}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                  <button
                    id="btn-simulate-m6"
                    className="btn btn-primary"
                    style={{ marginTop: '14px', width: '100%', fontSize: '13px' }}
                    type="submit"
                    disabled={submittingEvent}
                  >
                    <PlayCircle size={15} /> Disparar Evento M6
                  </button>
                </form>

                {/* ── M7: Pago Capturado ── */}
                <form onSubmit={event => void handleDispatchOfficialEvent(event, 'M7')} style={{ padding: '16px', background: 'rgba(0,0,0,0.2)', borderRadius: '12px', border: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                  <div>
                    <div style={{ fontWeight: 600, color: '#10b981', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <CreditCard size={16} /> M7: Pago Capturado
                    </div>
                    <p style={{ fontSize: '12px', color: '#9ca3af', marginBottom: '12px' }}>
                      Notifica la acreditación de cobro por pasarela y registra el comprobante digital.
                    </p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '9px' }}>
                      <div className="form-group">
                        <label htmlFor="sim-m7-tipo-de-evento" className="form-label" style={{ fontSize: '11px' }}>Tipo de Evento</label>
                        <select
                          id="sim-m7-tipo-de-evento"
                          className="form-select"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simPayment.tipoEvento}
                          onChange={(e) => setSimPayment({ ...simPayment, tipoEvento: e.target.value })}
                        >
                          <option value="PAGO_CAPTURADO">PAGO_CAPTURADO</option>
                          <option value="REINTEGRO_REGISTRADO">REINTEGRO_REGISTRADO</option>
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m7-id-de-pago-paymentid" className="form-label" style={{ fontSize: '11px' }}>ID de Pago (paymentId)</label>
                        <input
                          id="sim-m7-id-de-pago-paymentid"
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simPayment.paymentId}
                          onChange={(e) => setSimPayment({ ...simPayment, paymentId: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m7-id-de-viaje-tripid" className="form-label" style={{ fontSize: '11px' }}>ID de Viaje (tripId)</label>
                        <input
                          id="sim-m7-id-de-viaje-tripid"
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simPayment.tripId}
                          onChange={(e) => setSimPayment({ ...simPayment, tripId: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m7-email-del-usuario" className="form-label" style={{ fontSize: '11px' }}>Email del Usuario</label>
                        <input
                          id="sim-m7-email-del-usuario"
                          type="email"
                          required
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simPayment.userEmail}
                          onChange={(e) => setSimPayment({ ...simPayment, userEmail: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m7-monto-ars" className="form-label" style={{ fontSize: '11px' }}>Monto ($ ARS)</label>
                        <input
                          id="sim-m7-monto-ars"
                          type="number"
                          min="0.01"
                          step="0.01"
                          required
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simPayment.amount}
                          onChange={(e) => setSimPayment({ ...simPayment, amount: Number(e.target.value) })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m7-metodo-de-pago" className="form-label" style={{ fontSize: '11px' }}>Método de Pago</label>
                        <select
                          id="sim-m7-metodo-de-pago"
                          className="form-select"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simPayment.paymentMethod}
                          onChange={(e) => setSimPayment({ ...simPayment, paymentMethod: e.target.value })}
                        >
                          <option value="MERCADOPAGO">Mercado Pago</option>
                          <option value="TARJETA_CREDITO">Tarjeta de Crédito</option>
                          <option value="EFECTIVO">Efectivo</option>
                        </select>
                      </div>
                    </div>
                  </div>
                  <button
                    id="btn-simulate-m7"
                    className="btn btn-primary"
                    style={{ marginTop: '14px', width: '100%', fontSize: '13px' }}
                    type="submit"
                    disabled={submittingEvent}
                  >
                    <PlayCircle size={15} /> Disparar Evento M7
                  </button>
                </form>

                {/* ── M9: Reserva Confirmada ── */}
                <form onSubmit={event => void handleDispatchOfficialEvent(event, 'M9')} style={{ padding: '16px', background: 'rgba(0,0,0,0.2)', borderRadius: '12px', border: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                  <div>
                    <div style={{ fontWeight: 600, color: '#f59e0b', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Calendar size={16} /> M9: Reserva Confirmada
                    </div>
                    <p style={{ fontSize: '12px', color: '#9ca3af', marginBottom: '12px' }}>
                      Notifica la confirmación de viaje programado y emite recordatorios por correo.
                    </p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '9px' }}>
                      <div className="form-group">
                        <label htmlFor="sim-m9-tipo-de-evento" className="form-label" style={{ fontSize: '11px' }}>Tipo de Evento</label>
                        <select
                          id="sim-m9-tipo-de-evento"
                          className="form-select"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simReservation.tipoEvento}
                          onChange={(e) => setSimReservation({ ...simReservation, tipoEvento: e.target.value })}
                        >
                          <option value="RESERVA_CONFIRMADA">RESERVA_CONFIRMADA</option>
                          <option value="RESERVA_RECORDATORIO">RESERVA_RECORDATORIO</option>
                          <option value="RESERVA_CREADA">RESERVA_CREADA</option>
                          <option value="RESERVA_MODIFICADA">RESERVA_MODIFICADA</option>
                          <option value="RESERVA_ACTIVADA">RESERVA_ACTIVADA</option>
                          <option value="RESERVA_CANCELADA">RESERVA_CANCELADA</option>
                          <option value="RESERVA_VENCIDA">RESERVA_VENCIDA</option>
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m9-id-de-reserva" className="form-label" style={{ fontSize: '11px' }}>ID de Reserva</label>
                        <input
                          id="sim-m9-id-de-reserva"
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simReservation.reservationId}
                          onChange={(e) => setSimReservation({ ...simReservation, reservationId: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m9-email-pasajero" className="form-label" style={{ fontSize: '11px' }}>Email Pasajero</label>
                        <input
                          id="sim-m9-email-pasajero"
                          type="email"
                          required
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simReservation.passengerEmail}
                          onChange={(e) => setSimReservation({ ...simReservation, passengerEmail: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m9-horario-programado" className="form-label" style={{ fontSize: '11px' }}>Horario de mañana (hora local)</label>
                        <input
                          id="sim-m9-horario-programado"
                          type="time"
                          required
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simReservation.scheduledTime}
                          onChange={(e) => setSimReservation({ ...simReservation, scheduledTime: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m9-origen" className="form-label" style={{ fontSize: '11px' }}>Origen</label>
                        <input
                          id="sim-m9-origen"
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simReservation.origin}
                          onChange={(e) => setSimReservation({ ...simReservation, origin: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-m9-destino" className="form-label" style={{ fontSize: '11px' }}>Destino</label>
                        <input
                          id="sim-m9-destino"
                          className="form-input"
                          style={{ padding: '5px 8px', fontSize: '12px' }}
                          value={simReservation.destination}
                          onChange={(e) => setSimReservation({ ...simReservation, destination: e.target.value })}
                        />
                      </div>
                    </div>
                  </div>
                  <button
                    id="btn-simulate-m9"
                    className="btn btn-primary"
                    style={{ marginTop: '14px', width: '100%', fontSize: '13px' }}
                    type="submit"
                    disabled={submittingEvent}
                  >
                    <PlayCircle size={15} /> Disparar Evento M9
                  </button>
                </form>
              </div>

              {/* ─── CONSOLA DE AUDITORÍA CON FILTROS DINÁMICOS Y BUSCADOR (RNF-15) ─── */}
              <div className="bg-[#070a11] p-4 sm:p-5 rounded-xl border border-white/10 w-full min-w-0">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 mb-3.5">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h4 className="text-sm font-semibold text-slate-100">
                      Consola de Eventos en Tiempo Real ({simulationLog.length})
                    </h4>
                    {/* Filtros dinámicos por módulo */}
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11px] text-slate-400 flex items-center gap-1">
                        <Filter size={12} /> Módulo:
                      </span>
                      <div className="inline-flex bg-white/5 rounded-lg p-0.5 border border-white/5">
                        {(['ALL', ...simulatorModules] as const).map((m) => (
                          <button
                            key={m}
                            aria-pressed={simModuleFilter === m}
                            className={`px-2.5 py-1 text-[11px] rounded-md transition-colors ${
                              simModuleFilter === m
                                ? 'bg-indigo-600 font-semibold text-white'
                                : 'text-slate-400 hover:text-white'
                            }`}
                            onClick={() => setSimModuleFilter(m)}
                          >
                            {m === 'ALL' ? 'Todos' : m}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Buscador reactivo en vivo */}
                  <div className="flex items-center gap-2 w-full lg:w-auto">
                    <div className="relative flex-1 lg:w-60">
                      <input
                        className="form-input w-full"
                        type="search"
                        aria-label="Buscar eventos por ID, tipo o correo"
                        placeholder="Buscar ID, evento o email..."
                        style={{ padding: '6px 10px 6px 28px', fontSize: '12px' }}
                        value={simSearchFilter}
                        onChange={(e) => setSimSearchFilter(e.target.value)}
                      />
                      <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    </div>
                    {simulationLog.length > 0 && (
                      <button
                        className="btn btn-secondary btn-sm shrink-0"
                        style={{ padding: '6px 10px', fontSize: '11px' }}
                        onClick={() => setSimulationLog([])}
                        disabled={submittingEvent}
                      >
                        Limpiar
                      </button>
                    )}
                  </div>
                </div>

                {/* Lista filtrada de logs */}
                {filteredSimulationLog.length === 0 ? (
                      <div style={{ textAlign: 'center', padding: '24px 12px', color: '#6b7280', fontSize: '13px' }}>
                        {simulationLog.length === 0
                          ? 'Sin eventos ejecutados en esta sesión. Selecciona un módulo arriba y haz clic en "Disparar Evento".'
                          : 'No se encontraron eventos que coincidan con los filtros aplicados.'}
                      </div>
                ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '280px', overflowY: 'auto', paddingRight: '4px' }}>
                      {filteredSimulationLog.map(event => (
                        <div
                          key={event.eventoId}
                          style={{
                            fontSize: '12px',
                            fontFamily: 'monospace',
                            color: event.error ? '#ef4444' : '#e5e7eb',
                            background: 'rgba(255,255,255,0.03)',
                            padding: '8px 12px',
                            borderRadius: '6px',
                            borderLeft: `3px solid ${event.error ? '#ef4444' : event.status === 202 ? '#10b981' : '#6366f1'}`,
                            overflowWrap: 'anywhere',
                          }}
                        >
                          <div>[{event.timestamp}] [{simulationStatus(event)}] {event.module} · {event.eventType}</div>
                          <div>{event.eventoId} · #{event.referenceId} · {event.recipient}</div>
                          {event.error && <div>{event.error}</div>}
                          {event.status === 202 && <SimulationEffects event={event} />}
                        </div>
                      ))}
                    </div>
                )}
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

function simulationStatus(event: SimulationResult) {
  if (event.status === 202) return 'HTTP 202 Accepted';
  if (event.status !== undefined) return `HTTP ${event.status}`;
  return event.error ? 'Error de conexión' : 'Enviando evento…';
}

function SimulationEffects({ event }: { event: SimulationResult }) {
  const pending = event.checking ? 'verificando…' : 'sin confirmación';
  return (
    <>
      <div>
        Comprobante · {event.receipt ? (
          <a
            href={`${API_BASE}/comprobantes/${encodeURIComponent(event.receipt.id)}/pdf`}
            onClick={(e) => {
              e.preventDefault();
              void openAuthenticatedPdf(
                API_BASE,
                `${API_BASE}/comprobantes/${encodeURIComponent(event.receipt!.id)}/pdf`,
                `comprobante-${event.receipt!.code}.pdf`,
              );
            }}
          >
            {event.receipt.code} (PDF)
          </a>
        ) : event.receiptTripId ? pending : 'no corresponde a este evento'}
      </div>
      <div>
        Correo · {event.delivery?.status === 'SENT'
          ? 'despachado'
          : event.delivery?.status === 'FAILED'
            ? `falló el envío${event.delivery.error ? ` (${event.delivery.error})` : ''}`
            : pending}
      </div>
    </>
  );
}
