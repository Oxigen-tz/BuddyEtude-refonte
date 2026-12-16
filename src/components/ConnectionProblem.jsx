import React, { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";

// Affiché à la place de « Connexion requise » quand le compte n'a pas pu être chargé (réseau
// instable, serveurs de connexion en erreur) : l'étudiant n'est PAS déconnecté, il peut réessayer.
// Nouvelle tentative automatique dès que la connexion Internet revient.
export default function ConnectionProblem({ kind }) {
  const { t } = useTranslation();
  const { openLogin } = useAuth();
  const retry = () => window.location.reload();

  useEffect(() => {
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, []);

  return (
    <div role="alert" className="relative max-w-md mx-auto my-12 sm:my-20 animate-in fade-in slide-in-from-bottom-2 duration-500">
      <div className="absolute -inset-10 rounded-full bg-amber-400/15 blur-3xl" />
      <div className="relative text-center py-12 px-6 sm:px-10 bg-white dark:bg-ink-900 rounded-[2rem] border border-gray-200/80 dark:border-ink-700 shadow-lift">
        <div className="w-16 h-16 bg-gradient-to-br from-amber-400 to-orange-500 rounded-2xl flex items-center justify-center mx-auto mb-6 text-white">
          <WifiOff className="w-7 h-7" />
        </div>
        <h1 className="font-display text-2xl font-bold text-gray-900 dark:text-white mb-3">{t("auth.problemTitle")}</h1>
        <p className="text-gray-600 dark:text-gray-400 text-sm mb-8 leading-relaxed">
          {t(kind === "load" ? "auth.problemLoad" : "auth.problemSession")}
        </p>
        <Button onClick={retry} className="w-full h-12 rounded-2xl bg-gradient-to-r from-brand-600 to-purple-600 text-white shadow-glow">
          <RefreshCw className="w-4 h-4 mr-2" /> {t("auth.problemRetry")}
        </Button>
        <button type="button" onClick={openLogin} className="inline-block mt-5 text-sm font-medium text-gray-500 dark:text-gray-400 hover:text-brand-600 dark:hover:text-brand-300 transition-colors">
          {t("auth.problemRelogin")}
        </button>
      </div>
    </div>
  );
}
