import type { Role } from "@/lib/roles"

export const demoAccountRoles = new Map<string, Role>([
  ["admin@nodedrbistro.in", "restaurant-admin"],
  ["hello@nodedrbistro.in", "restaurant-admin"],
  ["orders@nodedrbistro.in", "pos-orders"],
  ["kitchen@nodedrbistro.in", "pos-kitchen"],
  ["reception@nodedrbistro.in", "pos-reception"],
])
