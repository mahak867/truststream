// Writes docs/architecture.svg (for the README and submission form) from the
// same source the app renders. Colours are fixed for a white background.
import { readFileSync, writeFileSync } from "node:fs";
const src = readFileSync(new URL("../src/components/architectureSvg.ts", import.meta.url), "utf8");
const body = src.slice(src.indexOf("export const ARCHITECTURE_SVG"));
const fns = src.slice(src.indexOf("const ACCENT"), src.indexOf("export const ARCHITECTURE_SVG"));
const js = (fns + body).replace(/: number|: string|: boolean/g, "").replace("export const", "const") + "\nARCHITECTURE_SVG;";
let svg = eval(js);
svg = svg.replace(/currentColor/g, "#1f2328").replace(/<defs>/, '<rect width="1260" height="450" fill="#ffffff"/>\n  <defs>');
writeFileSync(new URL("../docs/architecture.svg", import.meta.url), svg);
console.log("wrote docs/architecture.svg");
