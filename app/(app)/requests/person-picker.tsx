"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { links } from "@/lib/links";

/** 換人看津貼資格 */
export function PersonPicker({ people, value }: { people: { id: string; name: string }[]; value: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <label className="block max-w-xs text-sm font-medium text-foreground">
      員工
      <select
        value={value}
        disabled={pending}
        onChange={(e) => start(() => router.push(links.allowanceCheck(e.target.value)))}
        className="mt-1.5 block h-12 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
      >
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  );
}
