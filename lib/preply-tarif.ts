/**
 * Relevé du tarif affiché sur le profil Preply d'Alban.
 *
 * Le site annonce le prix Preply du moment, barré d'un prix de référence réglé
 * dans l'administration. Deux précautions, parce qu'on lit une page qu'on ne
 * maîtrise pas :
 *
 * - la page contient aussi les prix de tuteurs suggérés. Le bloc schema.org
 *   « offers » est le seul qui décrive à coup sûr le profil lui-même : il sert
 *   de référence, et on ne retient un bloc interne que s'il lui correspond ;
 * - Preply convertit le prix dans la devise du visiteur (donc, côté serveur,
 *   dans celle du centre de données). Le bloc interne porte le facteur de
 *   conversion : en divisant, on retrouve le prix en dollars, identique d'où
 *   qu'on lise la page.
 *
 * Si la lecture échoue, le dernier relevé réussi reste affiché, et à défaut le
 * prix de repli réglé dans l'administration. Le site n'affiche jamais rien
 * d'autre qu'un prix qu'Alban a lui-même fixé quelque part.
 */

export const PROFIL_FR = 'https://preply.com/fr/tuteur/3727337';
export const PROFIL_EN = 'https://preply.com/en/tutor/3727337';

export const profilPreply = (langue: string): string => (langue === 'en' ? PROFIL_EN : PROFIL_FR);

/** Au-delà d'une heure, on retente une lecture. */
export const FRAICHEUR_MS = 60 * 60 * 1000;
/** Garde-fou : un cours particulier ne coûte ni 2 $ ni 500 $. Hors de ces bornes, on n'y croit pas. */
export const PRIX_MIN = 5;
export const PRIX_MAX = 200;

export type Tarif = {
  /** Prix du cours en dollars, tel que Preply le facture avant conversion. */
  montant: number;
  /** Relevé réussi le… (ISO). */
  releveLe: string;
  /** Dernière tentative, réussie ou non : sert à ne pas marteler Preply. */
  essaiLe: string;
};

export type StoreTarif = {
  get: <T>(cle: string) => Promise<T | null>;
  set: (cle: string, valeur: unknown) => Promise<unknown>;
};

export const CLE_TARIF = 'preply:tarif';

export type Releve =
  | { ok: true; montant: number; devise: string; montantLocal: number }
  | { ok: false; raison: string };

const arrondir = (n: number) => Math.round(n * 100) / 100;

export const prixPlausible = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= PRIX_MIN && n <= PRIX_MAX;

/**
 * Prix du profil, lu dans le HTML de la page.
 * Le bloc schema.org donne le prix dans la devise servie ; le bloc interne
 * correspondant donne le facteur de conversion, donc le prix en dollars.
 */
export function lirePrixPreply(html: string): Releve {
  const offre = html.match(/"offers":\{[^{}]*"priceCurrency":"([A-Z]{3})","price":"([0-9]+(?:\.[0-9]+)?)"/);
  if (!offre) return { ok: false, raison: 'prix introuvable sur la page' };

  const devise = offre[1];
  const montantLocal = Number(offre[2]);
  if (!prixPlausible(montantLocal)) return { ok: false, raison: `prix invraisemblable (${offre[2]})` };

  // on ne retient que le bloc interne qui décrit ce même prix : les autres sont
  // ceux des tuteurs suggérés en bas de page
  const blocs = html.matchAll(
    /"price":\{"currency":\{[^{}]*"code":"([A-Z]{3})"[^{}]*"factor":([0-9]+(?:\.[0-9]+)?)[^{}]*\},"value":"([0-9]+(?:\.[0-9]+)?)"\}/g,
  );
  for (const bloc of blocs) {
    if (bloc[1] !== devise || Number(bloc[3]) !== montantLocal) continue;
    const facteur = Number(bloc[2]);
    if (!Number.isFinite(facteur) || facteur <= 0) continue;
    const montant = arrondir(montantLocal / facteur);
    if (!prixPlausible(montant)) continue;
    return { ok: true, montant, devise, montantLocal };
  }

  // pas de facteur : si la page est déjà servie en dollars, le prix l'est aussi
  if (devise === 'USD') return { ok: true, montant: montantLocal, devise, montantLocal };
  return { ok: false, raison: `prix lu en ${devise}, sans facteur de conversion` };
}

/** Télécharge le profil et en extrait le tarif. Ne lève jamais. */
export async function telechargerTarif(url = PROFIL_FR): Promise<Releve> {
  try {
    const res = await fetch(url, {
      headers: {
        // une page publique, lue comme un navigateur la lirait
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'fr-FR,fr;q=0.9',
      },
      cache: 'no-store',
    });
    if (!res.ok) return { ok: false, raison: `Preply a répondu ${res.status}` };
    return lirePrixPreply(await res.text());
  } catch (e) {
    return { ok: false, raison: e instanceof Error ? e.message : 'lecture impossible' };
  }
}

/** Le relevé en cache, s'il est exploitable. */
export function tarifEnregistre(brut: unknown): Tarif | null {
  if (!brut || typeof brut !== 'object') return null;
  const t = brut as Partial<Tarif>;
  if (!prixPlausible(t.montant) || typeof t.releveLe !== 'string') return null;
  return { montant: t.montant, releveLe: t.releveLe, essaiLe: typeof t.essaiLe === 'string' ? t.essaiLe : t.releveLe };
}

/** Faut-il retenter une lecture ? On se fie à la dernière tentative, pas au dernier succès. */
export function aRafraichir(tarif: Tarif | null, maintenant = new Date()): boolean {
  if (!tarif) return true;
  const essai = new Date(tarif.essaiLe).getTime();
  if (Number.isNaN(essai)) return true;
  return maintenant.getTime() - essai >= FRAICHEUR_MS;
}

/**
 * Relit le tarif et le range. Le montant précédent est conservé si la lecture
 * échoue : mieux vaut un prix d'hier qu'un prix disparu.
 */
export async function rafraichirTarif(
  redis: StoreTarif,
  maintenant = new Date(),
  lire: (url?: string) => Promise<Releve> = telechargerTarif,
): Promise<Tarif | null> {
  const precedent = tarifEnregistre(await redis.get(CLE_TARIF));
  const releve = await lire();
  const essaiLe = maintenant.toISOString();

  if (!releve.ok) {
    if (!precedent) return null;
    const inchange: Tarif = { ...precedent, essaiLe };
    await redis.set(CLE_TARIF, inchange);
    return inchange;
  }

  const tarif: Tarif = { montant: releve.montant, releveLe: essaiLe, essaiLe };
  await redis.set(CLE_TARIF, tarif);
  return tarif;
}

/** Remise en pourcentage, arrondie comme sur les pages publiques. 0 s'il n'y en a pas. */
export function remise(reference: number, prix: number): number {
  if (!(reference > 0) || !(prix > 0) || prix >= reference) return 0;
  return Math.ceil((reference - prix) / reference * 100);
}
