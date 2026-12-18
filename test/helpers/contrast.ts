// R228, R234: the colors a stylesheet gives, worked out as a browser does, and their WCAG contrast. Only the forms the
// screens use: a token (`var(--x)`) and `color-mix(in oklab, var(--a), var(--b) N%)` of two opaque tokens.

type Rgb = [number, number, number];

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toGamma = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const rgbOf = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb;

function oklabOf(rgb: Rgb): Rgb {
  const [r, g, b] = rgb.map(toLinear) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function rgbOfOklab([L, a, b]: Rgb): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return linear.map((x) => Math.min(1, Math.max(0, toGamma(x)))) as Rgb;
}

/** The color of `value` with the tokens of a theme (`{ "--fg": "#161b21", … }`). */
export function colorOf(value: string, tokens: Record<string, string>): Rgb {
  const token = (name: string): string => {
    const hex = tokens[name];
    if (hex === undefined || !/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`no color ${name}`);
    return hex;
  };
  const plain = /^var\((--[\w-]+)\)$/.exec(value);
  if (plain) return rgbOf(token(plain[1]!));
  const mix = /^color-mix\(in oklab, var\((--[\w-]+)\), var\((--[\w-]+)\) (\d+(?:\.\d+)?)%\)$/.exec(value);
  if (!mix) throw new Error(`not a color this reads: ${value}`);
  const [a, b, p] = [oklabOf(rgbOf(token(mix[1]!))), oklabOf(rgbOf(token(mix[2]!))), Number(mix[3]) / 100];
  return rgbOfOklab(a.map((v, i) => v * (1 - p) + b[i]! * p) as Rgb);
}

const luminance = (rgb: Rgb) => rgb.map(toLinear).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i]!, 0);

/** WCAG 2 contrast ratio of two colors. */
export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
