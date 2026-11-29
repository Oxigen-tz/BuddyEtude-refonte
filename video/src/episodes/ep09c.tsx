// Épisode 9, hook « identification » (humour) : « Les ondes stationnaires du 1er coup ? Vous mentez. »
// Gros plan sur Camille dépassée dès l'image 0 ; la chute (« moi aussi, du 1er coup ») répond au hook.
import React from "react";
import { Cam } from "../engine/Episode";
import { Fumee } from "../engine/Accessoires";
import { camille, script } from "./distribution";
import { planAide, planDemande, planGalere, planHugo, planQuestion, planTableau, planVictoire, schema } from "./ep09-commun";

const GROS_PLAN: Cam = { position: [1.85, 1.62, 1.95], cible: [0.12, 1.3, -0.3], fov: 36, derive: 0.6 };

export default script(
  "ep09c",
  [
    planGalere(0, 4.8, GROS_PLAN),
    {
      type: "chambre",
      de: 4.8,
      a: 6.6,
      acteur: camille([{ t: 0, pose: "gratte", expression: "inquiet" }]),
      extra: <Fumee position={[0.1, 1.72, 0]} />,
    },
    planAide(6.6, 9.8),
    planDemande(9.8, 11.3),
    planHugo(11.3, 13.0),
    planTableau(13.0, 17.9, schema({ ligne: 0.1, haut: 0.4, bas: 1.4, noeuds: 2.6, ventre: 3.3, formule: 3.9 })),
    planVictoire(17.9, 20.9),
    planQuestion(20.9, 23.3),
  ],
  { accroche: true, citron: true },
);
