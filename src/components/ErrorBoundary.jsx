import React from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { reportError } from "@/lib/monitoring";

// Une erreur d'affichage faisait disparaître tout le site (écran blanc). Ici, seule la page en
// erreur est remplacée par un message ; le menu reste utilisable et changer de page repart à zéro.
class Boundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  componentDidCatch(error) { reportError(error); }

  componentDidUpdate(previous) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  render() { return this.state.failed ? <PageError /> : this.props.children; }
}

function PageError() {
  const { t } = useTranslation();
  return (
    <div role="alert" className="max-w-md mx-auto my-12 text-center py-12 px-6 bg-white dark:bg-ink-900 rounded-3xl border border-gray-200/80 dark:border-ink-700">
      <AlertTriangle className="w-10 h-10 mx-auto mb-4 text-amber-500" aria-hidden="true" />
      <h1 className="font-display text-xl font-bold text-gray-900 dark:text-white mb-2">{t("pageError.title")}</h1>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-6">{t("pageError.desc")}</p>
      <Button onClick={() => window.location.reload()} className="rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white">
        <RefreshCw className="w-4 h-4 mr-2" /> {t("pageError.retry")}
      </Button>
    </div>
  );
}

export default function ErrorBoundary({ children }) {
  const { pathname, search } = useLocation();
  return <Boundary resetKey={pathname + search}>{children}</Boundary>;
}
