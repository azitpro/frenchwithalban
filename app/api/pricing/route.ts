import { Redis } from '@upstash/redis';
import { NextResponse, after } from 'next/server';
import { aRafraichir, rafraichirTarif, remise, tarifEnregistre, CLE_TARIF } from '@/lib/preply-tarif';

const redis = Redis.fromEnv();

type Reglages = {
  /** Prix de référence, barré sur les pages publiques. */
  realPrice: number;
  /** Prix de repli, affiché seulement si le tarif Preply n'a jamais pu être lu. */
  discountPrice: number;
  currency: string;
  duration: string;
};

const DEFAUT: Reglages = {
  realPrice: 37,
  discountPrice: 37,
  currency: '$',
  duration: '50 min',
};

/**
 * Lecture publique des tarifs (pages Cours et Réserver).
 *
 * Le prix affiché est celui du profil Preply, relevé au plus une fois par heure.
 * La lecture ne se fait jamais pendant la requête du visiteur : on sert ce qu'on
 * a, et on relit ensuite en arrière-plan. Réglages : /api/admin/pricing.
 */
export async function GET() {
  let reglages = DEFAUT;
  let tarif = null;
  try {
    const [brutReglages, brutTarif] = await Promise.all([redis.get<Reglages>('pricing'), redis.get(CLE_TARIF)]);
    reglages = { ...DEFAUT, ...(brutReglages ?? {}) };
    tarif = tarifEnregistre(brutTarif);
  } catch {
    // Redis muet : on sert les valeurs par défaut plutôt que rien
  }

  if (aRafraichir(tarif)) {
    // after() tient la fonction éveillée : une promesse laissée de côté serait gelée avec la réponse
    try {
      after(() => rafraichirTarif(redis));
    } catch {
      // hors contexte de requête : tant pis, on relira au prochain passage
    }
  }

  // le tarif Preply est en dollars ; sans relevé, on retombe sur le prix de repli et sa devise
  const discountPrice = tarif ? tarif.montant : reglages.discountPrice;
  const currency = tarif ? '$' : reglages.currency;

  return NextResponse.json({
    realPrice: reglages.realPrice,
    discountPrice,
    currency,
    duration: reglages.duration,
    pourcentage: remise(reglages.realPrice, discountPrice),
    source: tarif ? 'preply' : 'reglages',
    releveLe: tarif?.releveLe ?? null,
  });
}
