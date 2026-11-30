"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { toast } from "@workspace/ui-web/toast";

/** A small button in a row is a full tap target on a phone (lemru-design, rule 5). */
export const ROW_BUTTON = "h-10 sm:h-9";

/** After a change: read the provider lists again and say what happened. */
export const useChanged = () => {
  const queryClient = useQueryClient();
  return async (title: string) => {
    await queryClient.invalidateQueries({ queryKey: ["admin", "providers"] });
    toast.add({ title, type: "success" });
  };
};

export const onError = (error: Error) =>
  toast.add({ title: error.message, type: "error" });

/** Deleting takes two clicks: the second one, on the same button, confirms. */
export const ConfirmButton = ({
  label,
  isPending,
  onConfirm,
}: {
  label: string;
  isPending: boolean;
  onConfirm: () => void;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const [isArmed, setIsArmed] = useState(false);

  return (
    <Button
      variant={isArmed ? "destructive" : "ghost"}
      size="sm"
      type="button"
      className={ROW_BUTTON}
      disabled={isPending}
      onBlur={() => setIsArmed(false)}
      onClick={() => {
        if (!isArmed) {
          setIsArmed(true);
          return;
        }
        setIsArmed(false);
        onConfirm();
      }}
    >
      {isArmed ? t("admin:providers.accounts.confirm") : label}
    </Button>
  );
};

/**
 * The open state of a dialog whose form starts fresh at each opening. The form
 * is keyed by `opening`, so it is made anew when the dialog opens and stays
 * while it closes: taking it away at once left the drawer waiting for a
 * closing animation that never ended, and the next tap on the page was lost.
 */
export const useFreshDialog = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [opening, setOpening] = useState(0);
  const onOpenChange = (isNowOpen: boolean) => {
    if (isNowOpen) {
      setOpening((count) => count + 1);
    }
    setIsOpen(isNowOpen);
  };
  return { isOpen, opening, onOpenChange, close: () => setIsOpen(false) };
};
