import type { Project } from "@/api/types";

/** A link to the public block explorer for a transaction, when the project is on Sepolia. */
export function txLink(project: Project, hash: string) {
  return project.network?.explorer ? `${project.network.explorer}/tx/${hash}` : null;
}

export function addressLink(project: Project, address: string) {
  return project.network?.explorer ? `${project.network.explorer}/address/${address}` : null;
}

export const onSepolia = (project: Project) => project.network?.name === "sepolia";
