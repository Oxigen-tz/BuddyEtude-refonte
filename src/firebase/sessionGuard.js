// Protection de la session de connexion.
//
// Problème : à chaque ouverture du site, Firebase Auth revérifie le compte auprès de Google
// (accounts:lookup, après rafraîchissement du jeton). Si cette vérification échoue pour une autre
// raison qu'une coupure réseau (erreur 503 passagère, jeton App Check refusé, quota, facturation
// coupée…), Firebase EFFACE la session enregistrée : l'étudiant était déconnecté sans raison,
// sur ordinateur comme sur téléphone.
//
// Solution :
//  1. On note la dernière erreur renvoyée par les serveurs de connexion de Google (code + statut).
//  2. La session enregistrée n'est effacée que si la déconnexion est voulue : bouton
//     « Se déconnecter », suppression du compte, ou réponse du serveur disant que le compte n'est
//     plus valable (mot de passe changé, compte désactivé ou supprimé). Sinon, elle est gardée et
//     l'appli réessaie (AuthContext), et l'incident part dans Sentry avec la raison exacte.
const LEGIT_LOGOUT = /^(TOKEN_EXPIRED|USER_DISABLED|USER_NOT_FOUND|INVALID_REFRESH_TOKEN|INVALID_ID_TOKEN)$/;
const AUTH_API = /(identitytoolkit|securetoken)\.googleapis\.com/;
const RECENT_MS = 15000;

let lastError = null; // { status, code, endpoint, at }
let allowUntil = 0;
let blocked = null;

const recent = (e) => e && Date.now() - e.at < RECENT_MS;

// Déconnexion voulue (bouton, suppression du compte) : la session peut être effacée
export function allowSessionRemoval(ms = RECENT_MS) { allowUntil = Date.now() + ms; }

// Dernière erreur des serveurs de connexion, si elle est récente
export const recentAuthError = () => (recent(lastError) ? { ...lastError } : null);

// Effacement de session refusé depuis le dernier appel (puis remis à zéro)
export function takeBlockedRemoval() { const b = blocked; blocked = null; return b; }

// Le serveur a dit que le compte n'est plus valable : vraie déconnexion
export const serverEndedSession = () => recent(lastError) && LEGIT_LOGOUT.test(lastError.code);

function endpointOf(url) {
  if (url.includes('securetoken')) return 'securetoken';
  return (url.match(/accounts:\w+/) || ['identitytoolkit'])[0];
}

// À appeler avant la création de l'objet Auth (Firebase lit window.fetch à chaque requête)
export function watchAuthApi() {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function' || window.fetch.__beAuthWatch) return;
  const original = window.fetch.bind(window);
  const wrapped = async (input, init) => {
    const url = typeof input === 'string' ? input : (input?.url || String(input || ''));
    if (!AUTH_API.test(url)) return original(input, init);
    try {
      const res = await original(input, init);
      if (!res.ok) {
        let code = '';
        try { code = String((await res.clone().json())?.error?.message || ''); } catch { /* pas du JSON */ }
        lastError = { status: res.status, code: code.split(/[\s:]/)[0].slice(0, 80) || `HTTP_${res.status}`, endpoint: endpointOf(url), at: Date.now() };
      }
      return res;
    } catch (error) {
      lastError = { status: 0, code: 'NETWORK', endpoint: endpointOf(url), at: Date.now() };
      throw error;
    }
  };
  wrapped.__beAuthWatch = true;
  window.fetch = wrapped;
}

// Stockage de session de Firebase (IndexedDB) dont l'effacement est contrôlé
export function guardedPersistence(Base) {
  class GuardedPersistence extends Base {
    async _remove(key) {
      const isSession = typeof key === 'string' && key.startsWith('firebase:authUser:');
      if (!isSession || Date.now() < allowUntil || serverEndedSession()) return super._remove(key);
      // Rien d'enregistré (premier passage, visiteur) : Firebase « efface » par principe, rien à garder
      const current = await this._get(key).catch(() => null);
      if (!current) return super._remove(key);
      blocked = { ...(recentAuthError() || { code: 'UNKNOWN', status: -1, endpoint: '' }), at: Date.now() };
      return undefined; // session gardée : l'appli réessaiera
    }
  }
  return GuardedPersistence;
}
