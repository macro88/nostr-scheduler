import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { InputError } from "../domain/brand.ts";
import { tenantId, type TenancyMode, type TenantId } from "../domain/tenant.ts";

export function resolveDataDir(input: {
  tenancy: TenancyMode;
  root: string;
  tenantId?: TenantId;
}): string {
  switch (input.tenancy) {
    case "off":
      return input.root;
    case "on": {
      const id = input.tenantId;
      if (id === undefined) throw new InputError("tenant_id", "required when tenancy is on");
      const dir = join(input.root, "tenants", id);
      mkdirSync(dir, { recursive: true });
      return dir;
    }
    default: {
      const unreachable: never = input.tenancy;
      return unreachable;
    }
  }
}

export function processDataDir(input: { tenancy: TenancyMode; root: string; tenantId?: string | undefined }): string {
  switch (input.tenancy) {
    case "off":
      return input.root;
    case "on": {
      const raw = input.tenantId?.trim() ?? "";
      if (raw === "") return input.root;
      return resolveDataDir({ tenancy: "on", root: input.root, tenantId: tenantId(raw) });
    }
    default: {
      const unreachable: never = input.tenancy;
      return unreachable;
    }
  }
}
