// Notifications push sur cet appareil (Firebase Cloud Messaging).
// Disponible si : clé VAPID fournie (VITE_FCM_VAPID_KEY), site en production (service
// worker), navigateur compatible. Sur iPhone/iPad, Apple ne les autorise que si BuddyEtude est
// ajouté à l'écran d'accueil (iOS 16.4+) : dans Safari, on explique comment l'installer.
// Le jeton de l'appareil est rangé dans users/<uid>/private/push, lu par les Cloud Functions
// (sendPush), et resynchronisé à chaque ouverture (un jeton peut changer ou expirer).
import { arrayRemove, arrayUnion, doc, getDoc, setDoc } from "firebase/firestore";
import app, { db } from "../firebase/config";

const VAPID_KEY = import.meta.env.VITE_FCM_VAPID_KEY;
const LOCAL_KEY = "buddyetude_push_token";
const pushRef = (uid) => doc(db, "users", uid, "private", "push");

// iPhone / iPad (les iPad récents se présentent comme un Mac avec écran tactile)
export function isIOS() {
  const ua = navigator.userAgent || "";
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

// Ouvert depuis l'icône de l'écran d'accueil (application installée)
export function isStandalone() {
  return window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
}

export async function pushSupported() {
  if (!VAPID_KEY || !import.meta.env.PROD) return false;
  if (!("serviceWorker" in navigator) || !("Notification" in window) || !("PushManager" in window)) return false;
  try {
    const { isSupported } = await import("firebase/messaging");
    return await isSupported();
  } catch {
    return false;
  }
}

// État des notifications sur cet appareil :
//  "enabled"     : activées et jeton connu du serveur
//  "available"   : possibles, pas encore activées
//  "denied"      : bloquées dans les réglages du navigateur
//  "ios-install" : iPhone/iPad dans Safari : il faut d'abord ajouter BuddyEtude à l'écran d'accueil
//  "unsupported" : navigateur incompatible
export async function pushStatus(uid) {
  if (!(await pushSupported())) {
    return VAPID_KEY && import.meta.env.PROD && isIOS() && !isStandalone() ? "ios-install" : "unsupported";
  }
  if (Notification.permission === "denied") return "denied";
  if (uid && (await pushEnabledHere(uid))) return "enabled";
  return "available";
}

// Jeton rangé par compte : si un autre compte se connecte sur le même appareil, il ne reçoit
// pas les notifications du précédent. (Ancienne clé sans uid reprise si le serveur la connaît.)
const localKey = (uid) => `${LOCAL_KEY}:${uid}`;
const readLocalToken = (uid) => { try { return localStorage.getItem(localKey(uid)); } catch { return null; } };
const writeLocalToken = (uid, token) => {
  try {
    if (token) localStorage.setItem(localKey(uid), token); else localStorage.removeItem(localKey(uid));
    localStorage.removeItem(LOCAL_KEY);
  } catch { /* stockage indisponible */ }
};
const readLegacyToken = () => { try { return localStorage.getItem(LOCAL_KEY); } catch { return null; } };
const serverTokens = async (uid) => {
  const snap = await getDoc(pushRef(uid)).catch(() => null);
  return snap?.exists() ? snap.data().tokens || [] : [];
};

// Activées sur CET appareil ? (jeton local encore présent côté serveur et permission accordée)
export async function pushEnabledHere(uid) {
  if (Notification.permission !== "granted") return false;
  let token = readLocalToken(uid);
  const tokens = await serverTokens(uid);
  if (!token) {
    const legacy = readLegacyToken();
    if (legacy && tokens.includes(legacy)) { writeLocalToken(uid, legacy); token = legacy; }
  }
  return Boolean(token && tokens.includes(token));
}

async function currentToken() {
  const { getMessaging, getToken } = await import("firebase/messaging");
  const registration = await navigator.serviceWorker.ready;
  return getToken(getMessaging(app), { vapidKey: VAPID_KEY, serviceWorkerRegistration: registration });
}

// Enregistre le jeton actuel de l'appareil (et retire l'ancien s'il a changé)
async function saveToken(uid, token) {
  const previous = readLocalToken(uid);
  await setDoc(pushRef(uid), { tokens: arrayUnion(token) }, { merge: true });
  if (previous && previous !== token) {
    await setDoc(pushRef(uid), { tokens: arrayRemove(previous) }, { merge: true }).catch(() => {});
  }
  writeLocalToken(uid, token);
}

// Renvoie "granted", "denied" (refusé dans le navigateur) ou lève une erreur.
// Doit être appelée depuis un clic (exigence de Safari).
export async function enablePush(uid) {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission;
  await saveToken(uid, await currentToken());
  return "granted";
}

// À chaque ouverture : si les notifications ont été activées sur cet appareil, on revérifie le
// jeton (il peut changer, ou avoir été retiré par le serveur après une erreur d'envoi).
// Sans cela, l'appareil cessait de recevoir les notifications sans que personne ne le voie.
export async function syncPushToken(uid) {
  if (!uid || !(await pushSupported()) || Notification.permission !== "granted") return;
  const enabled = await pushEnabledHere(uid); // reprend aussi l'ancienne clé locale
  const local = readLocalToken(uid);
  if (!local) return; // jamais activées pour ce compte sur cet appareil
  const token = await currentToken();
  if (!token || (enabled && token === local)) return;
  await saveToken(uid, token);
}

// Déconnexion : cet appareil ne doit plus afficher les messages du compte (ordinateur partagé)
export async function disablePushOnLogout(uid) {
  if (readLocalToken(uid)) await disablePush(uid);
}

export async function disablePush(uid) {
  const token = readLocalToken(uid);
  if (token) await setDoc(pushRef(uid), { tokens: arrayRemove(token) }, { merge: true });
  try {
    const { getMessaging, deleteToken } = await import("firebase/messaging");
    await deleteToken(getMessaging(app));
  } catch { /* déjà supprimé */ }
  writeLocalToken(uid, null);
}
