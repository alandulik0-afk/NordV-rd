import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { HostedSite, SiteCategory } from '../types';
import { auth, db, handleFirestoreError, OperationType } from './firebase';

const SITES_COLLECTION = 'sites';
const VALID_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?$/;
const ALLOWED_CATEGORIES: SiteCategory[] = ['Portfölj', 'Restaurang', 'Företag', 'Produkt', 'Övrigt'];

function toIsoString(value: unknown): string {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === 'string') return value;
  return new Date().toISOString();
}

function docToSite(data: Record<string, unknown>): HostedSite {
  return {
    slug: String(data.slug || ''),
    title: String(data.title || 'Namnlös sida'),
    description: String(data.description || ''),
    category: ALLOWED_CATEGORIES.includes(data.category as SiteCategory)
      ? (data.category as SiteCategory)
      : 'Övrigt',
    html: String(data.html || ''),
    views: typeof data.views === 'number' ? data.views : 0,
    ownerId: typeof data.ownerId === 'string' ? data.ownerId : undefined,
    isPublic: data.isPublic !== false,
    thumbnailUrl: typeof data.thumbnailUrl === 'string' ? data.thumbnailUrl : undefined,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export async function listPublicSites(): Promise<HostedSite[]> {
  try {
    const q = query(
      collection(db, SITES_COLLECTION),
      where('isPublic', '==', true),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => docToSite(d.data() as Record<string, unknown>))
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, SITES_COLLECTION);
  }
}

export async function listUserSites(uid: string): Promise<HostedSite[]> {
  try {
    const q = query(
      collection(db, SITES_COLLECTION),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => docToSite(d.data() as Record<string, unknown>))
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, SITES_COLLECTION);
  }
}

export async function getSiteBySlug(slug: string): Promise<HostedSite | null> {
  if (!VALID_SLUG_RE.test(slug)) return null;
  const path = `${SITES_COLLECTION}/${slug}`;
  try {
    const snap = await getDoc(doc(db, SITES_COLLECTION, slug));
    if (!snap.exists()) return null;
    return docToSite(snap.data() as Record<string, unknown>);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function incrementSiteViews(slug: string): Promise<void> {
  if (!VALID_SLUG_RE.test(slug)) return;
  try {
    await updateDoc(doc(db, SITES_COLLECTION, slug), {
      views: increment(1),
    });
  } catch {
    // Non-fatal counter error (e.g., private site or offline)
  }
}

export interface CreateSiteInput {
  slug: string;
  title: string;
  description: string;
  category: SiteCategory;
  html: string;
  thumbnailUrl?: string;
  isPublic?: boolean;
}

export async function createCloudSite(input: CreateSiteInput): Promise<HostedSite> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Logga in med Google för att publicera webbsidan permanent i molnet.');
  }
  const slug = input.slug.trim().toLowerCase();
  if (!VALID_SLUG_RE.test(slug)) {
    throw new Error('Ogiltig adress. Använd endast a–z, 0–9 och bindestreck (2–62 tecken).');
  }
  const title = input.title.trim().slice(0, 100);
  if (!title) {
    throw new Error('Ange en titel för webbsidan.');
  }
  const html = input.html;
  if (!html.trim() || html.length > 750000) {
    throw new Error('HTML-koden måste vara mellan 1 och 750 000 tecken.');
  }

  const ref = doc(db, SITES_COLLECTION, slug);
  const path = `${SITES_COLLECTION}/${slug}`;
  try {
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) {
      throw new Error(`Adressen /s/${slug} används redan. Välj ett annat namn.`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('används redan')) {
      throw err;
    }
    // If read denied (private site owned by someone else), report taken
    throw new Error(`Adressen /s/${slug} är upptagen. Välj ett annat namn.`);
  }

  const payload: Record<string, unknown> = {
    slug,
    title,
    description: input.description.trim().slice(0, 260),
    category: ALLOWED_CATEGORIES.includes(input.category) ? input.category : 'Övrigt',
    html,
    ownerId: user.uid,
    isPublic: input.isPublic !== false,
    views: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (input.thumbnailUrl && input.thumbnailUrl.startsWith('/src/assets/images/')) {
    payload.thumbnailUrl = input.thumbnailUrl.slice(0, 240);
  }

  try {
    await setDoc(ref, payload);
    const nowIso = new Date().toISOString();
    return {
      slug,
      title,
      description: String(payload.description),
      category: payload.category as SiteCategory,
      html,
      views: 0,
      ownerId: user.uid,
      isPublic: Boolean(payload.isPublic),
      thumbnailUrl: typeof payload.thumbnailUrl === 'string' ? payload.thumbnailUrl : undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCloudSite(
  slug: string,
  patch: Partial<Pick<CreateSiteInput, 'title' | 'description' | 'category' | 'html' | 'isPublic'>>
): Promise<void> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Logga in med Google för att spara ändringar.');
  }
  const path = `${SITES_COLLECTION}/${slug}`;
  const updatePayload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (typeof patch.title === 'string') updatePayload.title = patch.title.trim().slice(0, 100);
  if (typeof patch.description === 'string')
    updatePayload.description = patch.description.trim().slice(0, 260);
  if (patch.category && ALLOWED_CATEGORIES.includes(patch.category))
    updatePayload.category = patch.category;
  if (typeof patch.html === 'string') {
    if (!patch.html.trim() || patch.html.length > 750000) {
      throw new Error('HTML-koden måste vara mellan 1 och 750 000 tecken.');
    }
    updatePayload.html = patch.html;
  }
  if (typeof patch.isPublic === 'boolean') updatePayload.isPublic = patch.isPublic;

  try {
    await updateDoc(doc(db, SITES_COLLECTION, slug), updatePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCloudSite(slug: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Logga in med Google för att ta bort webbsidan.');
  }
  const path = `${SITES_COLLECTION}/${slug}`;
  try {
    await deleteDoc(doc(db, SITES_COLLECTION, slug));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
