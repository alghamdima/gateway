"use client";

import { useId } from "react";

import { useTranslation } from "@workspace/i18n";
import { getNested, setNested } from "@workspace/shared/utils";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Switch } from "@workspace/ui-web/switch";

import {
  fieldKindOf,
  fieldsOf,
  isSecretField,
  labelOf,
  undrawnFieldsOf,
} from "./key-schema";

import type { KeySchemaNode } from "./key-schema";
import type { NestedRecord } from "@workspace/shared/utils";

/** The choice that stands for "not set" in a select. */
const UNSET = "__unset__";

interface FieldsProps {
  /** An object node of the key schema. */
  node: KeySchemaNode;
  /** Where the node sits in the key's blocks. */
  path: readonly string[];
  /** All the blocks of the key as the form holds them. */
  config: NestedRecord;
  onChange: (config: NestedRecord) => void;
  secretFields: readonly string[];
  /** The blocks as the gateway showed them, when a stored key is edited. */
  stored?: NestedRecord;
}

/**
 * The fields of a key's blocks, drawn from the gateway's schema: text, a
 * choice, a switch, a number, a list of texts, and groups of those. A secret
 * is typed blind; on a stored key it is left empty to keep what is there.
 */
export const KeyConfigFields = (props: FieldsProps) => {
  const { t } = useTranslation(["common", "admin"]);
  const undrawn = undrawnFieldsOf(props.node, props.path);

  return (
    <div className="flex flex-col gap-4">
      <Fields {...props} />
      {props.path.length === 0 && undrawn.length > 0 && (
        <p className="text-muted-foreground text-xs">
          {t("admin:providers.key.undrawn", { fields: undrawn.join(", ") })}
        </p>
      )}
    </div>
  );
};

const Fields = ({ node, path, ...rest }: FieldsProps) => (
  <>
    {fieldsOf(node).map(([name, property]) => (
      <Field
        key={name}
        name={name}
        node={property}
        path={[...path, name]}
        isRequired={node.required?.includes(name) ?? false}
        {...rest}
      />
    ))}
  </>
);

interface FieldProps extends FieldsProps {
  name: string;
  isRequired: boolean;
}

const Field = (props: FieldProps) => {
  const { name, node, path, isRequired } = props;
  const kind = fieldKindOf(node);

  if (kind === "unsupported") {
    return null;
  }
  if (kind === "group") {
    return <Group {...props} />;
  }
  if (kind === "switch") {
    return <SwitchField {...props} />;
  }
  return (
    <Labelled
      label={labelOf(name)}
      description={node.description}
      isRequired={isRequired}
    >
      {(id) =>
        kind === "choice" ? (
          <ChoiceField id={id} {...props} />
        ) : (
          <TextField id={id} kind={kind} {...props} path={path} />
        )
      }
    </Labelled>
  );
};

/** A group that must be filled is open; one that may be left out is folded. */
const Group = ({ name, node, isRequired, ...rest }: FieldProps) => {
  const body = (
    <div className="flex flex-col gap-4 pt-3">
      {node.description && (
        <p className="text-muted-foreground text-xs">{node.description}</p>
      )}
      <Fields node={node} {...rest} />
    </div>
  );

  if (isRequired) {
    return (
      <fieldset className="rounded-lg border p-3">
        <legend className="px-1 text-sm font-medium">{labelOf(name)}</legend>
        {body}
      </fieldset>
    );
  }
  return (
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer text-sm font-medium">
        {labelOf(name)}
      </summary>
      {body}
    </details>
  );
};

const Labelled = ({
  label,
  description,
  isRequired,
  children,
}: {
  label: string;
  description?: string;
  isRequired: boolean;
  children: (id: string) => React.ReactNode;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const id = useId();

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>
        {label}
        {isRequired && (
          <span className="text-muted-foreground font-normal">
            {t("admin:providers.key.required")}
          </span>
        )}
      </Label>
      {children(id)}
      {description && (
        <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
          {description}
        </p>
      )}
    </div>
  );
};

const TextField = ({
  id,
  kind,
  path,
  config,
  onChange,
  secretFields,
  stored,
}: FieldProps & { id: string; kind: "text" | "number" | "list" }) => {
  const { t } = useTranslation(["common", "admin"]);
  const value = getNested(config, path);
  const isSecret = isSecretField(secretFields, path);
  // a stored secret comes back masked: the box stays empty until staff type a new one
  const storedMask = isSecret ? getNested(stored, path) : undefined;
  const isUntouched = storedMask !== undefined && value === storedMask;

  const shown = () => {
    if (isUntouched) {
      return "";
    }
    if (Array.isArray(value)) {
      return value.join(", ");
    }
    return typeof value === "string" || typeof value === "number"
      ? String(value)
      : "";
  };

  const parsed = (text: string): unknown => {
    if (kind === "number") {
      return text === "" ? undefined : Number(text);
    }
    if (kind === "list") {
      return text
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    }
    // an emptied secret goes back to the stored one
    return text === "" && storedMask !== undefined ? storedMask : text;
  };

  return (
    <Input
      id={id}
      type={isSecret ? "password" : kind === "number" ? "number" : "text"}
      autoComplete="off"
      value={shown()}
      placeholder={
        typeof storedMask === "string" && storedMask
          ? t("admin:providers.key.keepSecret", { masked: storedMask })
          : kind === "list"
            ? t("admin:providers.key.listHint")
            : undefined
      }
      onChange={(event) =>
        onChange(setNested(config, path, parsed(event.target.value)))
      }
    />
  );
};

const ChoiceField = ({
  id,
  node,
  path,
  config,
  onChange,
  isRequired,
}: FieldProps & { id: string }) => {
  const { t } = useTranslation(["common", "admin"]);
  const value = getNested(config, path);
  const items = [
    ...(isRequired
      ? []
      : [{ value: UNSET, label: t("admin:providers.key.unset") }]),
    ...(node.enum ?? []).map((option) => ({ value: option, label: option })),
  ];

  return (
    <Select
      items={items}
      value={typeof value === "string" && value ? value : UNSET}
      onValueChange={(next) =>
        onChange(
          setNested(
            config,
            path,
            typeof next === "string" && next !== UNSET ? next : undefined,
          ),
        )
      }
    >
      <SelectTrigger id={id}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};

const SwitchField = ({ name, node, path, config, onChange }: FieldProps) => {
  const id = useId();

  return (
    <div className="flex min-w-0 items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <Label htmlFor={id}>{labelOf(name)}</Label>
        {node.description && (
          <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
            {node.description}
          </p>
        )}
      </div>
      <Switch
        id={id}
        checked={getNested(config, path) === true}
        onCheckedChange={(isOn) => onChange(setNested(config, path, isOn))}
      />
    </div>
  );
};
