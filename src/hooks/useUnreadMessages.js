import { useEffect, useState } from "react";
import { arrayRemove, collection, limit, onSnapshot, query, updateDoc, where } from "firebase/firestore";
import { db } from "@/firebase/config";

/**
 * Messages non lus de l'utilisateur, en temps réel.
 * Chaque message envoyé porte unreadBy = [uid du destinataire] ; le destinataire s'en retire
 * en ouvrant la conversation (Messages.jsx).
 *
 * Accusé « distribué » (✓✓) : les nouveaux messages portent aussi undeliveredBy = [destinataire].
 * Dès que l'appli du destinataire reçoit le message (n'importe quelle page), il s'en retire ici.
 *
 * Renvoie { total, byUid } où byUid[uid de l'expéditeur] = nombre de messages non lus.
 */
export function useUnreadMessages(uid) {
  const [state, setState] = useState({ total: 0, byUid: {} });

  useEffect(() => {
    if (!uid) {
      setState({ total: 0, byUid: {} });
      return;
    }

    const unsub = onSnapshot(
      query(collection(db, "messages"), where("unreadBy", "array-contains", uid), limit(200)),
      (snap) => {
        const byUid = {};
        snap.docs.forEach((d) => {
          const data = d.data();
          const sender = data.senderUid;
          if (sender && sender !== uid) byUid[sender] = (byUid[sender] || 0) + 1;
          if ((data.undeliveredBy || []).includes(uid)) {
            updateDoc(d.ref, { undeliveredBy: arrayRemove(uid) })
              .catch((error) => console.warn("Message non marqué comme distribué :", error));
          }
        });
        setState({ total: Object.values(byUid).reduce((a, b) => a + b, 0), byUid });
      },
      (error) => console.error("Erreur de chargement des messages non lus:", error)
    );

    return () => unsub();
  }, [uid]);

  return state;
}
