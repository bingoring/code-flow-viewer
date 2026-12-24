// Invented code for the mockup: a shop whose recommendations are weighted by an hourly job and drawn when the home page opens.
export const CODE = {
  "example-worker:src/jobs/recommend.ts": `// Example only: read, never run.
import { findOnSale, countSold } from '../products/repo';
import { saveWeights } from '../picks/cache';

/** Runs once an hour. The schedule is kept on the server, not in this repo. */
export async function refreshPicks(): Promise<void> {
  const products = await findOnSale();
  const sold = await countSold(products, 7);
  const weights = toWeights(products, sold);
  await saveWeights(weights);
}

export function toWeights(products: Product[], sold: Map<number, number>): Weight[] {
  return products.map((p) => ({
    productId: p.id,
    weight: 1 + (sold.get(p.id) ?? 0),
    pinned: p.launchedAt > daysAgo(3),
  }));
}
`,
  "example-worker:src/products/repo.ts": `// Example only: read, never run.
import { db } from '../db';

export function findOnSale(): Promise<Product[]> {
  return db.query('SELECT * FROM products WHERE on_sale = 1');
}

export function countSold(products: Product[], days: number): Promise<Map<number, number>> {
  return db.countBy('order_items', 'product_id', products.map((p) => p.id), days);
}
`,
  "example-worker:src/picks/cache.ts": `// Example only: read, never run.
import { cache } from '../cache';

export function saveWeights(weights: Weight[]): Promise<void> {
  return cache.set('picks:weights', weights);
}
`,
  "example-web:src/pages/home.tsx": `// Example only: read, never run.
import { loadPicks } from '../api/picks';
import { PickList } from '../components/pick-list';

export default function HomePage() {
  const picks = usePromise(loadPicks);
  return <PickList items={picks} />;
}
`,
  "example-web:src/components/pick-list.tsx": `// Example only: read, never run.
export function PickList({ items = [] }: { items?: Pick[] }) {
  return items.map((p) => <a key={p.id} href={p.url}>{p.name}</a>);
}
`,
  "example-web:src/api/picks.ts": `// Example only: read, never run.
export async function loadPicks(): Promise<Pick[]> {
  const res = await fetch('/picks?count=6');
  return res.json();
}
`,
  "example-api:src/routes/picks.ts": `// Example only: read, never run.
import { Router } from 'express';
import { requireUser } from '../middleware/auth';
import { pickProducts } from '../picks/service';

export const picks = Router();
picks.get('/picks', requireUser, async (req, res) => {
  res.json(await pickProducts(req.user, Number(req.query.count)));
});
`,
  "example-api:src/middleware/auth.ts": `// Example only: read, never run.
export function requireUser(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return res.status(401).end();
  next();
}
`,
  "example-api:src/picks/service.ts": `// Example only: read, never run.
import { picksCache } from './cache';
import { trackedUrl } from './links';

export async function pickProducts(user: User, count: number): Promise<Pick[]> {
  const { products, weights } = await picksCache.read();
  if (products.length === 0) return [];

  const weightOf = new Map(weights.map((w) => [w.productId, w.weight]));
  const pinned = new Set(weights.filter((w) => w.pinned).map((w) => w.productId));

  const shown = products.filter((p) => isAvailable(p, user));
  const ordered = orderByWeight(shown, (p) => weightOf.get(p.id) ?? 0);
  const first = ordered.filter((p) => pinned.has(p.id)).slice(0, 1);
  const rest = ordered.filter((p) => !first.includes(p));

  return [...first, ...rest].slice(0, count).map((p) => ({
    id: p.id,
    name: p.name,
    url: trackedUrl(p.id, user.id, 'home'),
  }));
}

function isAvailable(product: Product, user: User): boolean {
  if (product.stock === 0) return false;
  return product.regions.length === 0 || product.regions.includes(user.region);
}

function orderByWeight<T>(items: T[], weightOf: (item: T) => number): T[] {
  return items
    .map((item) => ({ item, drawn: Math.random() ** (1 / weightOf(item)) }))
    .sort((a, b) => b.drawn - a.drawn)
    .map(({ item }) => item);
}
`,
  "example-api:src/picks/cache.ts": `// Example only: read, never run.
import { cache } from '../cache';

export const picksCache = {
  async read(): Promise<{ products: Product[]; weights: Weight[] }> {
    const [products, weights] = await Promise.all([cache.get('products:on-sale'), cache.get('picks:weights')]);
    return { products: products ?? [], weights: weights ?? [] };
  },
};
`,
  "example-api:src/picks/links.ts": `// Example only: read, never run.
import { config } from '../config';

export function trackedUrl(productId: number, userId: number, place: string): string {
  return \`\${config.trackHost}/click/\${place}/\${productId}?user=\${userId}\`;
}
`,
};
