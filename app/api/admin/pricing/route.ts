import { Redis } from '@upstash/redis';
import { NextRequest, NextResponse } from 'next/server';
import { isAdminRequest, unauthorizedResponse } from '@/lib/admin-auth';
import { CLE_TARIF, rafraichirTarif, tarifEnregistre } from '@/lib/preply-tarif';

const redis = Redis.fromEnv();
const NO_STORE = { 'Cache-Control': 'no-store' };

type Reglages = { realPrice: number; discountPrice: number; currency: string; duration: string };

const DEFAUT: Reglages = { realPrice: 37, discountPrice: 37, currency: '$', duration: '50 min' };

/**
 * Réglages bruts et dernier relevé du tarif Preply.
 * La lecture publique (/api/pricing) mélange les deux ; ici on les sépare, pour
 * qu'Alban voie ce qu'il a réglé d'un côté et ce que Preply affiche de l'autre.
 */
export async function GET(request: NextRequest) {
  if (!isAdminRequest(request)) return unauthorizedResponse();

  const [brutReglages, brutTarif] = await Promise.all([redis.get<Reglages>('pricing'), redis.get(CLE_TARIF)]);
  return NextResponse.json(
    { reglages: { ...DEFAUT, ...(brutReglages ?? {}) }, tarif: tarifEnregistre(brutTarif) },
    { headers: NO_STORE },
  );
}

// Modification des tarifs, ou relecture immédiate du profil Preply.
export async function POST(request: NextRequest) {
  if (!isAdminRequest(request)) return unauthorizedResponse();

  const body = await request.json().catch(() => null);

  if (body?.relire) {
    const tarif = await rafraichirTarif(redis);
    return NextResponse.json(
      { ok: Boolean(tarif), tarif, erreur: tarif ? undefined : "Le tarif n'a pas pu être lu sur Preply." },
      { headers: NO_STORE },
    );
  }

  const real = Number(body?.realPrice);
  const discount = Number(body?.discountPrice);

  if (!Number.isFinite(real) || !Number.isFinite(discount) || real <= 0 || discount <= 0) {
    return NextResponse.json({ error: 'Prix invalides' }, { status: 400, headers: NO_STORE });
  }
  if (discount > real) {
    return NextResponse.json({ error: 'Le prix de repli doit être inférieur ou égal au prix de référence' }, { status: 400, headers: NO_STORE });
  }
  const texte = (v: unknown, defaut: string) => (typeof v === 'string' && v.trim() && v.trim().length <= 20 ? v.trim() : defaut);

  const pricing: Reglages = {
    realPrice: real,
    discountPrice: discount,
    currency: texte(body?.currency, '$'),
    duration: texte(body?.duration, '50 min'),
  };
  await redis.set('pricing', pricing);
  return NextResponse.json({ ok: true, pricing }, { headers: NO_STORE });
}
