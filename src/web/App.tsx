import { useEffect, useState } from "react";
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

  if (route.page === "home") return <HomePage />;
  if (route.page === "flow") return <FlowScreen key={route.flowId} flowId={route.flowId} />;
  return <UnknownPage />;
}

export function UnknownPage() {
  return (
    <main className="page">
      <p role="alert">주소에 맞는 화면이 없습니다.</p>
      <p><a href="#/">첫 화면</a></p>
    </main>
  );
}
