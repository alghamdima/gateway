"use client";

import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Modal,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import type {
  AccessPolicy,
  AccessPolicySubject,
  PolicyMutations,
} from "~/modules/guardrails/lib/api";

export interface SubjectOption {
  value: string;
  label: string;
}

export const WORKSPACE = "workspace";
export const MEMBER = "member:";
export const KEY = "key:";

const toSubject = (value: string): AccessPolicySubject =>
  value.startsWith(MEMBER)
    ? { type: "member", userId: value.slice(MEMBER.length) }
    : value.startsWith(KEY)
      ? { type: "key", keyId: value.slice(KEY.length) }
      : { type: "workspace" };

const valueOf = (assignment: AccessPolicy["assignments"][number]) =>
  assignment.keyId !== null
    ? `${KEY}${assignment.keyId}`
    : assignment.memberUserId !== null
      ? `${MEMBER}${assignment.memberUserId}`
      : WORKSPACE;

interface PolicyItemProps {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly policy: Pick<AccessPolicy, "id" | "name" | "assignments">;
  /** What the policy does, in a line. */
  readonly summary: string;
  /** Where its words are: an access policy's, or a budget policy's. */
  readonly texts: "organization:guardrails" | "organization:guardrails.budget";
  readonly mutations: PolicyMutations;
  readonly subjects: SubjectOption[];
  /** Whether the plan lets it be edited and applied; taking it off and deleting it always work. */
  readonly canChange: boolean;
  readonly onEdit: () => void;
  readonly onChanged: () => Promise<unknown>;
}

/** One policy: what it allows, who it is on, and putting it on someone else. */
export const PolicyItem = ({
  organizationId,
  workspaceId,
  policy,
  summary,
  texts,
  mutations,
  subjects,
  canChange,
  onEdit,
  onChanged,
}: PolicyItemProps) => {
  const { t } = useTranslation(["common", "organization"]);
  const [picked, setPicked] = useState<string | null>(null);
  const [isConfirming, setIsConfirming] = useState(false);
  const assign = useMutation({ ...mutations.assign, onSettled: onChanged });
  const unassign = useMutation({
    ...mutations.unassign,
    onSettled: onChanged,
  });
  const remove = useMutation({ ...mutations.delete, onSettled: onChanged });
  const param = { organizationId, workspaceId, policyId: policy.id };
  const on = new Set(policy.assignments.map(valueOf));
  const candidates = subjects.filter((subject) => !on.has(subject.value));
  const labelOf = (value: string) =>
    subjects.find((subject) => subject.value === value)?.label ?? value;
  const isBusy = assign.isPending || unassign.isPending || remove.isPending;

  const handleDelete = async () => {
    await remove.mutateAsync(param);
    setIsConfirming(false);
    toast.add({
      title: t(`${texts}.delete.success`),
      type: "success",
    });
  };

  const handleAssign = async () => {
    if (!picked) return;
    await assign.mutateAsync({ ...param, subject: toSubject(picked) });
    setPicked(null);
  };

  return (
    <li className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <p className="font-medium [overflow-wrap:anywhere]">{policy.name}</p>
          <p className="text-muted-foreground text-sm">{summary}</p>
        </div>
        <div className="flex gap-2">
          {canChange && (
            <Button
              variant="outline"
              className="flex-1 sm:flex-none"
              onClick={onEdit}
            >
              {t("common:edit")}
            </Button>
          )}
          <Button
            variant="outline"
            className="flex-1 sm:flex-none"
            disabled={isBusy}
            onClick={() => setIsConfirming(true)}
          >
            {t("common:delete")}
          </Button>
        </div>
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">
          {t("organization:guardrails.assignments.title")}
        </p>
        {policy.assignments.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("organization:guardrails.assignments.none")}
          </p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {policy.assignments.map((assignment) => {
              const value = valueOf(assignment);
              return (
                <li key={value}>
                  <Badge variant="outline" className="h-10 gap-1 ps-3 sm:h-8">
                    <span className="[overflow-wrap:anywhere]">
                      {labelOf(value)}
                    </span>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-8 sm:size-6"
                      aria-label={t(
                        "organization:guardrails.assignments.remove",
                        { name: labelOf(value) },
                      )}
                      disabled={isBusy}
                      onClick={() =>
                        void unassign.mutateAsync({
                          ...param,
                          subject: toSubject(value),
                        })
                      }
                    >
                      <Icons.X className="size-4" />
                    </Button>
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
        {canChange && (
          <>
            <div className="flex max-w-xl flex-col gap-2 sm:flex-row">
              <Select
                items={candidates}
                value={picked}
                onValueChange={(value) => setPicked(value)}
              >
                <SelectTrigger
                  className="w-full"
                  aria-label={t("organization:guardrails.assignments.pick")}
                >
                  <SelectValue
                    placeholder={t(
                      "organization:guardrails.assignments.placeholder",
                    )}
                  />
                </SelectTrigger>
                <SelectContent>
                  {candidates.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                variant="outline"
                disabled={!picked || isBusy}
                onClick={() => void handleAssign()}
              >
                {t("organization:guardrails.assignments.add")}
              </Button>
            </div>
            <p className="text-muted-foreground text-xs">
              {t(`${texts}.assignments.hint`)}
            </p>
          </>
        )}
      </div>
      <Modal
        open={isConfirming}
        drawer={{ onOpenChange: setIsConfirming }}
        dialog={{ onOpenChange: setIsConfirming }}
      >
        <ModalContent>
          <ModalHeader>
            <ModalTitle>{t(`${texts}.delete.title`)}</ModalTitle>
            <ModalDescription>
              {t(`${texts}.delete.confirm`, { name: policy.name })}
            </ModalDescription>
          </ModalHeader>
          <ModalFooter>
            <ModalClose
              render={
                <Button variant="outline" type="button">
                  {t("cancel")}
                </Button>
              }
            />
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => void handleDelete()}
            >
              {remove.isPending ? <Spinner /> : t(`${texts}.delete.cta`)}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </li>
  );
};
