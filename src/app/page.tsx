import { Suspense } from "react";
import Cockpit from "./Cockpit";

// The trip builder reads today's date (India time) for its day picker, so it renders past a Suspense boundary.
export default function Page() {
  return <Suspense fallback={<div className="ws-app" aria-busy="true" />}><Cockpit /></Suspense>;
}
