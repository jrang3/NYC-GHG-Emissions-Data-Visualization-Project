import { createRoot } from "react-dom/client";
import CityMap from "./CityMap.jsx";
import "./index.css";

// No StrictMode: its double-invoked effects build the MapLibre instance twice
// in dev, which means two WebGL contexts and a duplicate round of tile fetches
// that gets aborted mid-flight. The map owns its own lifecycle via the effect's
// cleanup, so the extra mount only costs.
createRoot(document.getElementById("root")).render(<CityMap />);
