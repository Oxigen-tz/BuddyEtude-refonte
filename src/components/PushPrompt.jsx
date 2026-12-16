import React, { useEffect, useState } from "react";
import { BellRing, Share, SquarePlus, X, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useAuth } from "@/lib/AuthContext";
import { enablePush, pushStatus, syncPushToken } from "@/lib/push";

// Encart « Active les notifications » : sans lui, presque personne ne les activait (réglage
// caché dans Paramètres) et les étudiants ne voyaient pas les messages de leur binôme.
//  - Android / ordinateur : bouton Activer (demande d'autorisation du navigateur).
//  - iPhone / iPad dans Safari : marche à suivre pour ajouter BuddyEtude à l'écran d'accueil,
//    seule façon d'y recevoir des notifications ; l'encart propose ensuite d'activer.
// « Plus tard » le masque 7 jours sur cet appareil.
// Au passage, le jeton d'un appareil déjà activé est resynchronisé (syncPushToken).
const DISMISS_KEY = "be_push_prompt_dismissed_at";
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
const HIDDEN_ON = ["Whiteboard", "Call", "Settings", "Profile"];

const snoozed = () => {
  try { return Date.now() - Number(localStorage.getItem(DISMISS_KEY) || 0) < SNOOZE_MS; } catch { return false; }
};

export default function PushPrompt({ currentPageName }) {
  const { user } = useAuth();
  const { t } = useTranslation();
  const [status, setStatus] = useState(null);
  const [hidden, setHidden] = useState(snoozed);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!user?.uid) return;
    let alive = true;
    syncPushToken(user.uid).catch((error) => console.warn("Jeton de notification non resynchronisé :", error));
    pushStatus(user.uid).then((s) => { if (alive) setStatus(s); }).catch(() => {});
    return () => { alive = false; };
  }, [user?.uid]);

  if (!user || hidden || HIDDEN_ON.includes(currentPageName)) return null;
  if (status !== "available" && status !== "ios-install") return null;

  const dismiss = () => {
    setHidden(true);
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* stockage indisponible */ }
  };

  const activate = async () => {
    setBusy(true);
    try {
      const result = await enablePush(user.uid);
      if (result === "granted") {
        toast.success(t("pushPrompt.enabled"));
        setStatus("enabled");
      } else if (result === "denied") {
        toast.error(t("settings.preferences.pushDenied"));
        setStatus("denied");
      }
    } catch (error) {
      console.error(error);
      toast.error(t("pushPrompt.error"));
    } finally {
      setBusy(false);
    }
  };

  const ios = status === "ios-install";
  return (
    <div role="status" className="mx-4 sm:mx-6 mt-4 mb-1 rounded-2xl border border-indigo-200 dark:border-indigo-500/30 bg-indigo-50 dark:bg-indigo-500/10 px-4 py-3 flex items-start gap-3">
      <BellRing className="w-5 h-5 text-indigo-600 dark:text-indigo-300 shrink-0 mt-0.5" />
      <div className="flex-1 text-sm text-indigo-950 dark:text-indigo-100">
        <p className="font-semibold">{t(ios ? "pushPrompt.iosTitle" : "pushPrompt.title")}</p>
        {ios ? (
          <ol className="mt-1 space-y-1 opacity-90 list-decimal list-inside">
            <li>
              {t("pushPrompt.iosStep1")} <Share className="inline w-4 h-4 -mt-0.5" aria-label={t("pushPrompt.iosShare")} />
            </li>
            <li>
              {t("pushPrompt.iosStep2")} <SquarePlus className="inline w-4 h-4 -mt-0.5" aria-hidden="true" />
            </li>
            <li>{t("pushPrompt.iosStep3")}</li>
          </ol>
        ) : (
          <p className="mt-0.5 opacity-90">{t("pushPrompt.desc")}</p>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {!ios && (
            <button type="button" onClick={activate} disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-semibold px-3.5 py-1.5">
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}
              {t("pushPrompt.cta")}
            </button>
          )}
          <button type="button" onClick={dismiss} className="font-semibold text-indigo-700 dark:text-indigo-300 underline">
            {t("pushPrompt.later")}
          </button>
        </div>
      </div>
      <button type="button" onClick={dismiss} aria-label={t("pushPrompt.later")} className="p-1 rounded-lg text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-500/20">
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
