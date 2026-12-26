import { Awaited } from "../awaited.tsx";
import { later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";

const useForm = later(() => import("../new.tsx"));

/** Where new work begins. */
export function NewScreen(props: ScreenProps) {
  const form = useForm();
  // another place to begin in, or another thing to begin there, is another form: what became of the one is not said in the other
  return form ? <form.NewWork key={`${props.at["pc"] ?? ""}|${props.at["workspace"] ?? ""}|${props.at["for"] ?? ""}`} {...props} /> : <main className="grid h-full place-items-center bg-panel p-8 text-center text-dim"><Awaited part={useForm} /></main>;
}
