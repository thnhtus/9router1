import { Suspense } from "react";
import UnifiedAgentsClient from "./UnifiedAgentsClient";

export const metadata = {
  title: "Model Agents & Delegation",
};

export default function ModelAgentsPage() {
  return (
    <Suspense fallback={null}>
      <UnifiedAgentsClient />
    </Suspense>
  );
}
