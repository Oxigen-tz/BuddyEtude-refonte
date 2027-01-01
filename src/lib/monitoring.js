// Suivi des erreurs (Sentry) : uniquement si VITE_SENTRY_DSN est défini. Chargé à part pour ne
// pas alourdir le premier affichage. Aucune donnée personnelle (ni e-mail, ni IP, ni uid).
const dsn = import.meta.env.VITE_SENTRY_DSN;

let sentry = null;
export function initMonitoring() {
  if (!dsn) return Promise.resolve(null);
  if (!sentry) {
    sentry = import('@sentry/react').then((Sentry) => {
      Sentry.init({
        dsn,
        environment: import.meta.env.MODE,
        sendDefaultPii: false,
        tracesSampleRate: 0,
      });
      return Sentry;
    }).catch(() => null);
  }
  return sentry;
}

// Erreur d'affichage interceptée par ErrorBoundary (elle n'atteint donc plus Sentry toute seule)
export function reportError(error) {
  initMonitoring().then((Sentry) => Sentry?.captureException(error)).catch(() => {});
}

// Signale un incident (sans bloquer l'appli). extra : petites valeurs techniques seulement.
export function reportIssue(message, extra = {}, level = 'warning') {
  initMonitoring().then((Sentry) => {
    if (!Sentry) return;
    Sentry.withScope((scope) => {
      scope.setLevel(level);
      scope.setTag('incident', message);
      scope.setExtras(extra);
      Sentry.captureMessage(message);
    });
  }).catch(() => {});
  if (import.meta.env.DEV) console.warn('[incident]', message, extra);
}
