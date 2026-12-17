import { useEffect, useState } from "react";
import { ErrorBoundary } from "./ErrorBoundary";
import { FlowScreen } from "./flow/FlowScreen";
import { HomePage } from "./HomePage";
import { parseRoute, type Route } from "./route";

/** R129: the hash picks the screen. */
export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  // Another address draws anew, also after a screen that could not be drawn.
  return (
    <ErrorBoundary key={route.page === "flow" ? route.flowId : route.page} home={route.page === "home"}>
      {route.page === "home" && <HomePage />}
      {route.page === "flow" && <FlowScreen flowId={route.flowId} />}
      {route.page === "unknown" && <UnknownPage />}
    </ErrorBoundary>
  );
}

export function UnknownPage() {
  return (
    <main className="page">
      <p role="alert">주소에 맞는 화면이 없습니다.</p>
      <p><a href="#/">첫 화면</a></p>
    </main>
  );
}
