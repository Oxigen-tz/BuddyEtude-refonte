import React, { useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { Link } from "react-router-dom";
import { School, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { db } from "@/firebase/config";
import { useAuth } from "@/lib/AuthContext";
import { createPageUrl } from "@/utils";

// Bandeau pour les profils créés avant que l'établissement et la ville soient obligatoires :
// rien n'est bloqué ni effacé, mais le profil n'apparaît plus dans la recherche tant qu'ils
// manquent (voir hasUsableProfile dans Search.jsx). Masquable pour la session.
const DISMISS_KEY = "be_profile_reminder_dismissed";

export default function ProfileReminder({ currentPageName }) {
  const { user } = useAuth();
  const { t } = useTranslation();
  const [missing, setMissing] = useState([]);
  const [dismissed, setDismissed] = useState(() => {
    try { return sessionStorage.getItem(DISMISS_KEY) === "1"; } catch { return false; }
  });

  useEffect(() => {
    if (!user?.uid) return;
    return onSnapshot(doc(db, "users", user.uid), (snap) => {
      const d = snap.data();
      // Profil pas encore créé : c'est la redirection vers la page Profil qui s'en charge
      if (!d || d.profile_complete !== true) { setMissing([]); return; }
      setMissing([!d.school?.trim() && "school", !d.city?.trim() && "city"].filter(Boolean));
    }, () => setMissing([]));
  }, [user?.uid]);

  if (!missing.length || dismissed || currentPageName === "Profile") return null;
  const dismiss = () => {
    setDismissed(true);
    try { sessionStorage.setItem(DISMISS_KEY, "1"); } catch { /* stockage indisponible */ }
  };
  return (
    <div role="status" className="mx-4 sm:mx-6 mt-4 mb-1 rounded-2xl border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 px-4 py-3 flex items-start gap-3">
      <School className="w-5 h-5 text-amber-600 dark:text-amber-300 shrink-0 mt-0.5" />
      <div className="flex-1 text-sm text-amber-900 dark:text-amber-100">
        <p className="font-semibold">{t(missing.length === 2 ? "profileReminder.titleBoth" : missing[0] === "school" ? "profileReminder.titleSchool" : "profileReminder.titleCity")}</p>
        <p className="mt-0.5 opacity-90">{t("profileReminder.desc")}</p>
        <Link to={createPageUrl("Profile")} className="inline-block mt-2 font-semibold text-amber-800 dark:text-amber-200 underline">{t("profileReminder.cta")}</Link>
      </div>
      <button type="button" onClick={dismiss} aria-label={t("profileReminder.dismiss")} className="p-1 rounded-lg text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-500/20">
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
