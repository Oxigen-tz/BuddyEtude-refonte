import React from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

// Confirmation d'une action définitive. Basée sur Dialog (Radix) : le clavier reste dans la
// fenêtre, Échap la ferme et les lecteurs d'écran l'annoncent.
export default function ConfirmDialog({ open, onClose, onConfirm, icon: Icon, title, desc, cancelLabel, confirmLabel }) {
  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <DialogContent className="max-w-sm gap-0 bg-white dark:bg-ink-900 border-gray-100 dark:border-ink-700">
        <div className="w-12 h-12 bg-red-50 dark:bg-red-500/10 rounded-full flex items-center justify-center mb-4">
          <Icon className="w-6 h-6 text-red-500" aria-hidden="true" />
        </div>
        <DialogTitle className="text-xl font-bold text-gray-900 dark:text-white mb-2">{title}</DialogTitle>
        <DialogDescription className="text-sm text-gray-500 dark:text-gray-400 mb-8 leading-relaxed">{desc}</DialogDescription>
        <div className="flex gap-3 justify-end">
          <Button variant="ghost" onClick={onClose} className="text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-ink-800 rounded-xl font-medium">
            {cancelLabel}
          </Button>
          <Button onClick={onConfirm} className="bg-red-600 hover:bg-red-700 text-white rounded-xl font-medium">
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
