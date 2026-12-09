import React, { useState, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { ArrowRight, Check, Sparkles, Users, BadgeCheck, CalendarClock, Video } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { motion, useScroll, useTransform } from "framer-motion";
import { useLiteMotion } from "@/hooks/useLiteMotion";
import { Link } from "react-router-dom";
import { useTranslation, Trans } from "react-i18next";
import { loadFirebase, whenIdle, isBot } from "@/firebase/lazy";
import AppWindowMock from "./AppWindowMock";

const SOCIAL_PROOF_THRESHOLD = 20;
const EASE = [0.22, 1, 0.36, 1];

export default function HeroSection() {
  const { user, openLogin } = useAuth();
  const { t } = useTranslation();
  const reduce = useLiteMotion();
  const [studentCount, setStudentCount] = useState(null);

  useEffect(() => {
    if (isBot()) return undefined; // pas de compteur pour les robots (voir isBot)
    let cancelled = false;
    // Compteur public (stats/public.studentCount) : les règles interdisent de lister les profils
    // sans être connecté. Lu une fois la page affichée (Firebase chargé en différé).
    const cancelIdle = whenIdle(() => {
      loadFirebase()
        .then(({ firestore, db }) => firestore.getDoc(firestore.doc(db, "stats", "public")))
        .then((snap) => { if (!cancelled) setStudentCount(snap.exists() ? Number(snap.data().studentCount) || 0 : 0); })
        .catch((error) => { console.warn("Compteur d'étudiants indisponible :", error); if (!cancelled) setStudentCount(0); });
    });
    return () => { cancelled = true; cancelIdle(); };
  }, []);
  const showRealCount = studentCount !== null && studentCount >= SOCIAL_PROOF_THRESHOLD;

  // Défilement : la fenêtre de l'appli, inclinée en 3D, se redresse et grandit ; les cartes
  // flottantes bougent à des vitesses différentes (parallaxe) ; le texte s'efface en montant.
  const stageRef = useRef(null);
  const { scrollYProgress } = useScroll({ target: stageRef, offset: ["start end", "center center"] });
  const rotateX = useTransform(scrollYProgress, [0, 1], reduce ? [0, 0] : [32, 0]);
  const scale = useTransform(scrollYProgress, [0, 1], reduce ? [1, 1] : [0.86, 1]);
  const fastY = useTransform(scrollYProgress, [0, 1], reduce ? [0, 0] : [140, -30]);
  const slowY = useTransform(scrollYProgress, [0, 1], reduce ? [0, 0] : [60, -60]);
  const { scrollY } = useScroll();
  const textY = useTransform(scrollY, [0, 500], reduce ? [0, 0] : [0, -80]);
  const textOpacity = useTransform(scrollY, [0, 450], reduce ? [1, 1] : [1, 0.15]);

  const words = [
    ...t("hero.title1").split(" ").map((w) => ({ w })),
    ...t("hero.title_highlight").split(" ").map((w) => ({ w, hl: true })),
    ...t("hero.title2").split(" ").map((w) => ({ w })),
  ];

  const ctaClass = "h-14 px-8 rounded-2xl text-base text-white bg-gradient-to-r from-brand-600 via-purple-600 to-brand-600 bg-[length:200%_auto] hover:bg-right transition-[background-position] duration-700 shadow-glow group";

  return (
    <section className="relative pt-32 sm:pt-40 pb-10 overflow-hidden">
      {/* Fond : aurore animée, quadrillage et halo */}
      <div className="absolute inset-0 -z-0 pointer-events-none">
        <div className="absolute -top-[20%] left-[5%] w-[60vw] h-[60vw] max-w-[820px] max-h-[820px] rounded-full bg-brand-600/35 blur-[120px] animate-aurora" />
        <div className="absolute top-[5%] right-[-10%] w-[45vw] h-[45vw] max-w-[620px] max-h-[620px] rounded-full bg-purple-600/30 blur-[120px] animate-aurora-slow" />
        <div className="absolute top-[35%] left-[30%] w-[35vw] h-[35vw] max-w-[480px] max-h-[480px] rounded-full bg-coral-500/15 blur-[120px] animate-aurora" />
        <div className="absolute inset-0 bg-grid mask-radial opacity-70" />
      </div>

      <motion.div style={{ y: textY, opacity: textOpacity }} className="relative max-w-5xl mx-auto px-4 sm:px-6 text-center">
        <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: EASE }}>
          <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] backdrop-blur px-4 py-1.5 text-xs sm:text-sm font-semibold text-white/85">
            <span className="relative flex w-2 h-2">
              <span className="absolute inline-flex h-full w-full rounded-full bg-lime-400 opacity-75 animate-ping" />
              <span className="relative inline-flex w-2 h-2 rounded-full bg-lime-400" />
            </span>
            {t("landing.heroBadge")}
          </span>
        </motion.div>

        {/* Orbi, la mascotte des vidéos (image fixe tirée du projet video/, Orbi-site-content) */}
        <img src="/orbi/orbi-content.webp" alt="" aria-hidden="true" width="522" height="344" decoding="async"
          className="pointer-events-none select-none absolute -right-1 -top-9 sm:-top-4 sm:-right-2 lg:-right-12 lg:-top-6 w-12 sm:w-24 lg:w-32 rotate-[8deg] drop-shadow-[0_12px_30px_rgba(124,92,255,0.45)] animate-float" />

        <h1 className="mt-7 font-display text-[2.9rem] leading-[0.98] sm:text-7xl lg:text-[6.2rem] font-extrabold tracking-[-0.03em] text-white">
          {/* Vrais espaces entre les mots animés : sans eux, les moteurs lisaient le titre d'un seul bloc */}
          {words.map((x, i) => (
            <React.Fragment key={i}>
              {i > 0 && " "}
              <motion.span
                initial={{ opacity: 0, y: 50, filter: "blur(14px)" }}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                transition={{ delay: 0.15 + i * 0.08, duration: 0.9, ease: EASE }}
                className={`inline-block ${x.hl ? "hl-marker" : ""}`}
              >
                {x.w}
              </motion.span>
            </React.Fragment>
          ))}
        </h1>

        <motion.p initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.7, duration: 0.8, ease: EASE }}
          className="mt-7 text-lg sm:text-xl text-white/65 max-w-2xl mx-auto leading-relaxed">
          {t("hero.subtitle_part1")}
          <strong className="text-white font-semibold">{t("hero.subtitle_bold")}</strong>
          {t("hero.subtitle_part2")}
        </motion.p>

        <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.85, duration: 0.8, ease: EASE }}
          className="mt-10 flex flex-col sm:flex-row gap-3 justify-center">
          {user ? (
            // Lien stylé en bouton (et non un bouton dans un lien : sur iPhone, le toucher n'ouvrait pas toujours la page)
            <Button asChild size="lg" className={`w-full sm:w-auto ${ctaClass}`}><Link to="/Dashboard">{t("hero.btn_dashboard")}<ArrowRight className="w-5 h-5 transition-transform group-hover:translate-x-1" /></Link></Button>
          ) : (
            <Button size="lg" onClick={openLogin} className={ctaClass}>{t("hero.btn_start")}<ArrowRight className="w-5 h-5 transition-transform group-hover:translate-x-1" /></Button>
          )}
          <Button asChild size="lg" variant="outline" className="w-full sm:w-auto h-14 px-8 rounded-2xl text-base bg-white/[0.04] border-white/15 text-white hover:bg-white/10 hover:text-white backdrop-blur">
            <a href="#how">{t("landing.secondaryCta")}</a>
          </Button>
        </motion.div>

        <motion.ul initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 1.05, duration: 0.8 }}
          className="mt-5 flex flex-wrap gap-x-6 gap-y-2 justify-center text-sm font-medium text-white/60">
          {["free", "verified", "europe"].map((k) => (
            <li key={k} className="inline-flex items-center gap-1.5">
              <span className="w-5 h-5 rounded-full bg-lime-300/15 flex items-center justify-center"><Check className="w-3 h-3 text-lime-300" strokeWidth={3} /></span>
              {t(`landing.trust.${k}`)}
            </li>
          ))}
        </motion.ul>

        {/* Téléphone : le haut d'une vraie carte de binôme dépasse sous les boutons, pour montrer le produit */}
        <div className="relative sm:hidden mt-8 -mb-4 mx-auto max-w-sm rounded-2xl bg-white/[0.07] border border-white/15 p-4 text-left shadow-lift" aria-hidden="true">
          {/* Carte de démonstration : signalée comme exemple, pour ne pas passer pour un vrai profil */}
          <span className="absolute -top-2.5 left-4 rounded-full bg-ink-950 border border-white/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.12em] text-white/60">{t("landing.mock.example")}</span>
          <div className="flex items-center gap-3">
            <span className="relative w-12 h-12 rounded-xl bg-gradient-to-br from-coral-400 to-purple-500 text-white text-sm font-bold flex items-center justify-center shrink-0">
              LM<BadgeCheck className="absolute -bottom-1 -right-1 w-4 h-4 text-sky-400 fill-ink-900" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-bold text-white">{t("landing.mock.name")}</p>
              <p className="text-xs text-white/55 truncate">{t("landing.mock.meta")}</p>
            </div>
            <span className="shrink-0 h-9 px-3 rounded-xl bg-white text-gray-900 text-xs font-bold flex items-center">{t("landing.mock.contact")}</span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold border bg-lime-300/10 border-lime-300/30 text-lime-200">{t("buddyCard.match.subjects", { count: 3 })}</span>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold border bg-white/[0.06] border-white/10 text-white/75">{t("buddyCard.match.level")}</span>
          </div>
        </div>

        {studentCount !== null && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 1.2, duration: 0.7 }}
            className="mt-7 inline-flex items-center gap-3 rounded-2xl bg-white/[0.05] border border-white/10 backdrop-blur px-4 py-2.5">
            <div className="flex -space-x-2">
              {["from-brand-400 to-brand-600", "from-coral-300 to-coral-500", "from-lime-300 to-lime-500"].map((g) => (
                <span key={g} className={`w-7 h-7 rounded-full bg-gradient-to-br ${g} ring-2 ring-ink-950 flex items-center justify-center`}>
                  {showRealCount ? <Users className="w-3.5 h-3.5 text-white" /> : <Sparkles className="w-3.5 h-3.5 text-white" />}
                </span>
              ))}
            </div>
            <p className="text-sm text-white/70">
              <Trans i18nKey={showRealCount ? "hero.social.active" : "hero.social.early"} values={{ count: studentCount }}
                components={{ bold: <strong className="text-white font-bold" /> }} />
            </p>
          </motion.div>
        )}
      </motion.div>

      {/* Scène 3D */}
      <div ref={stageRef} className="relative mt-10 sm:mt-14 px-3 sm:px-6 [perspective:1400px]">
        <motion.div
          initial={{ opacity: 0, y: 80 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.5, duration: 1.1, ease: EASE }}
          style={{ rotateX, scale, transformOrigin: "50% 0%" }}
          className="relative max-w-6xl mx-auto"
        >
          <AppWindowMock />

          {/* Cartes flottantes en parallaxe */}
          <motion.div style={{ y: fastY }} className="hidden sm:block absolute -left-2 sm:-left-6 lg:-left-16 top-[18%] w-[190px] sm:w-[250px] origin-top-left scale-[0.8] sm:scale-100 rounded-2xl bg-white/[0.08] border border-white/15 backdrop-blur-xl p-3.5 shadow-lift" aria-hidden="true">
            <div className="flex items-center gap-2.5">
              <span className="relative w-10 h-10 rounded-xl bg-gradient-to-br from-coral-400 to-purple-500 text-white text-xs font-bold flex items-center justify-center">
                LM<BadgeCheck className="absolute -bottom-1 -right-1 w-4 h-4 text-sky-400 fill-ink-900" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-bold text-white">{t("landing.mock.name")}</p>
                <p className="text-[11px] text-white/55 truncate">{t("landing.mock.meta")}</p>
              </div>
            </div>
            {/* Mêmes repères que les cartes de la recherche : l'application n'affiche aucun pourcentage */}
            <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 1.6, duration: 0.6, ease: EASE }} className="mt-3 flex flex-wrap gap-1.5">
              <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold border bg-lime-300/10 border-lime-300/30 text-lime-200">{t("buddyCard.match.subjects", { count: 3 })}</span>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold border bg-white/[0.06] border-white/10 text-white/75">{t("buddyCard.match.level")}</span>
            </motion.div>
          </motion.div>

          <motion.div style={{ y: slowY }} className="absolute -right-2 sm:-right-6 lg:-right-14 bottom-[12%] w-[210px] sm:w-[270px] origin-bottom-right scale-[0.8] sm:scale-100 rounded-2xl bg-white text-gray-900 p-3.5 shadow-lift flex items-center gap-3" aria-hidden="true">
            <span className="w-10 h-10 rounded-xl bg-lime-300 flex items-center justify-center shrink-0"><CalendarClock className="w-5 h-5" /></span>
            <div className="min-w-0">
              <p className="text-sm font-bold truncate">{t("landing.mock.session")}</p>
              <p className="text-xs text-gray-500 flex items-center gap-1"><Video className="w-3 h-3" /> {t("landing.mock.sessionWhen")}</p>
            </div>
          </motion.div>

          <motion.div style={{ y: fastY }} className="hidden sm:flex absolute right-[18%] -top-6 items-center gap-2 rounded-full bg-gradient-to-r from-brand-600 to-purple-600 text-white text-sm font-bold px-4 py-2 shadow-glow" aria-hidden="true">
            {t("landing.story.accepted")}
          </motion.div>
        </motion.div>
      </div>
    </section>
  );
}
