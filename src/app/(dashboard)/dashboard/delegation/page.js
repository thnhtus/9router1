import { redirect } from "next/navigation";

export default function DelegationPage() {
  redirect("/dashboard/model-agents?tab=delegation");
}
