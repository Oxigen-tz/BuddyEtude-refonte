// Plans communs aux trois versions de l'épisode 9 (hooks à tester) : même histoire que ep09,
// rythmée sur la voix. Chaque fonction reçoit le début et la fin du plan (en secondes).
import React from "react";
import { Plan } from "../engine/Episode";
import { TraceUI } from "../engine/CarteUI";
import { Fumee, Picto } from "../engine/Accessoires";
import { BAS, HAUT, camille, hugo } from "./distribution";

const VERT = "#2f9d7e";
const ONDE_HAUT = "M8 38 Q 22 8 36 38 T 64 38 T 92 38";
const ONDE_BAS = "M8 38 Q 22 68 36 38 T 64 38 T 92 38";

/** Le schéma d'Hugo, chaque élément à son temps (secondes, temps local de la carte). */
export const schema = (o: { ligne: number; haut: number; bas: number; noeuds: number; ventre: number; formule: number; vite?: boolean; cercles?: boolean }): TraceUI[] => {
  const d = (x: number) => (o.vite ? Math.min(x, 0.15) : x);
  return [
    { type: "trait", d: "M8 38 L92 38", couleur: "#9b96c4", t: o.ligne, duree: d(0.5), largeur: 0.4 },
    { type: "trait", d: ONDE_HAUT, couleur: VERT, t: o.haut, duree: d(1.4), largeur: 0.9, auteur: o.vite ? undefined : "Hugo", x: 20, y: 14 },
    { type: "trait", d: ONDE_BAS, couleur: VERT, t: o.bas, duree: d(1.4), largeur: 0.9 },
    ...(o.cercles
      ? ([
          { type: "entoure", cx: 36, cy: 38, rx: 3.6, ry: 3.6, couleur: "#e0314f", t: o.noeuds, duree: 0.5 },
          { type: "entoure", cx: 64, cy: 38, rx: 3.6, ry: 3.6, couleur: "#e0314f", t: o.noeuds + 0.4, duree: 0.5 },
        ] as TraceUI[])
      : []),
    { type: "texte", x: 28, y: 42, contenu: "nœud", couleur: "#e0314f", t: o.noeuds, duree: d(0.6), taille: 0.8, auteur: o.vite ? undefined : "Hugo" },
    { type: "texte", x: 56, y: 42, contenu: "nœud", couleur: "#e0314f", t: o.noeuds + 0.4, duree: d(0.6), taille: 0.8 },
    { type: "texte", x: 15, y: 2, contenu: "ventre", couleur: VERT, t: o.ventre, duree: d(0.6), taille: 0.8 },
    { type: "texte", x: 6, y: 58, contenu: "nœuds tous les λ/2", couleur: "#14102e", t: o.formule, duree: 1.0, taille: 0.9 },
  ];
};

export const planTableau = (de: number, a: number, traces: TraceUI[], avance?: number): Plan => ({
  type: "ui",
  de,
  a,
  avance,
  carte: { type: "tableau", titre: "Ondes stationnaires", traces },
});

export const planAide = (de: number, a: number): Plan => ({
  type: "ui",
  de,
  a,
  carte: {
    type: "recherche",
    mode: "help",
    requete: "Physique",
    choisi: 0,
    tChoisi: Math.min(1.4, (a - de) * 0.6),
    profils: [
      { nom: "Hugo", niveau: "Licence 3 · Physique", avance: "Physique", couleur: VERT, verifie: true },
      { nom: "Inès", niveau: "Prépa · MP", avance: "Physique", couleur: "#a98bff" },
    ],
  },
});

export const planDemande = (de: number, a: number): Plan => ({
  type: "ui",
  de,
  a,
  carte: { type: "demande", aide: "Physique", nom: "Hugo", message: "Je bloque sur les ondes stationnaires 🙏", tEnvoi: Math.max(0.9, a - de - 0.6) },
});

export const planHugo = (de: number, a: number): Plan => ({
  type: "bu",
  de,
  a,
  acteur: hugo([{ t: 0, pose: "clavier", frappe: 1, expression: "neutre" }, { t: 0.6, frappe: 0, expression: "surpris" }, { t: 1.4, pose: "clavier", frappe: 1, expression: "content" }]),
  incrust: { de: 0.4, y: 1060, echelle: 0.62, carte: { type: "notif", titre: "Demande d'aide en Physique", texte: "Camille aimerait ton aide.", icone: "🙋" } },
});

export const planGalere = (de: number, a: number, camera?: Plan["camera"]): Plan => ({
  type: "chambre",
  de,
  a,
  camera,
  acteur: camille([{ t: 0, pose: "tete-mains", expression: "fatigue" }]),
  extra: <Fumee position={[0.15, 1.62, 0]} />,
});

export const planVictoire = (de: number, a: number): Plan => ({
  type: "chambre",
  de,
  a,
  acteur: camille([{ t: 0, pose: "victoire", expression: "content" }]),
  extra: <Picto texte="💡" position={[1.0, 1.62, 0.6]} de={0.2} taille={0.24} />,
});

export const planQuestion = (de: number, a: number): Plan => ({
  type: "chambre",
  de,
  a,
  acteur: camille([{ t: 0, pose: "repos", expression: "content", regard: 0.75 }]),
  mascotte: { t: 0 },
  extra: <Picto texte="?" position={[0.95, 1.78, -0.45]} de={0.2} taille={0.24} />,
});

export const planLien = (de: number, a: number): Plan => ({
  type: "facade",
  de,
  a,
  fenetres: [
    { centre: HAUT, cote: 1, acteur: camille([{ t: 0, pose: "repos", expression: "inquiet" }, { t: 1.2, expression: "content", regard: 0.4 }]) },
    { centre: BAS, cote: -1, acteur: hugo([{ t: 0, pose: "clavier", frappe: 1, expression: "content" }]) },
  ],
  fils: [{ de: 1, vers: 0, t: 0.1, duree: 1.2 }],
});
