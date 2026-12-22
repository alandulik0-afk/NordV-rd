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
import type { HostedSite, SiteCategory, SiteSourceType } from '../types';
import { auth, db, handleFirestoreError, OperationType } from './firebase';

const SITES_COLLECTION = 'sites';
const VALID_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?$/;
const ALLOWED_CATEGORIES: SiteCategory[] = ['Portfölj', 'Restaurang', 'Företag', 'Produkt', 'Övrigt'];

function toIsoString(value: unknown): string {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === 'string') return value;
  return new Date().toISOString();
}

const ALLOWED_SOURCE_TYPES: SiteSourceType[] = ['ai', 'html', 'github', 'url', 'template'];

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
    sourceType: ALLOWED_SOURCE_TYPES.includes(data.sourceType as SiteSourceType)
      ? (data.sourceType as SiteSourceType)
      : undefined,
    sourceUrl: typeof data.sourceUrl === 'string' && data.sourceUrl ? data.sourceUrl : undefined,
    githubRepo:
      typeof data.githubRepo === 'string' && data.githubRepo ? data.githubRepo : undefined,
    githubBranch:
      typeof data.githubBranch === 'string' && data.githubBranch ? data.githubBranch : undefined,
    githubPath:
      typeof data.githubPath === 'string' && data.githubPath ? data.githubPath : undefined,
    customDomain:
      typeof data.customDomain === 'string' && data.customDomain ? data.customDomain : undefined,
    domainVerified: typeof data.domainVerified === 'boolean' ? data.domainVerified : undefined,
    domainVerifyToken:
      typeof data.domainVerifyToken === 'string' && data.domainVerifyToken
        ? data.domainVerifyToken
        : undefined,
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
  sourceType?: SiteSourceType;
  sourceUrl?: string;
  githubRepo?: string;
  githubBranch?: string;
  githubPath?: string;
  customDomain?: string;
  domainVerified?: boolean;
  domainVerifyToken?: string;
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
  if (input.sourceType && ALLOWED_SOURCE_TYPES.includes(input.sourceType)) {
    payload.sourceType = input.sourceType;
  }
  if (typeof input.sourceUrl === 'string' && input.sourceUrl.trim()) {
    payload.sourceUrl = input.sourceUrl.trim().slice(0, 500);
  }
  if (typeof input.githubRepo === 'string' && input.githubRepo.trim()) {
    payload.githubRepo = input.githubRepo.trim().slice(0, 140);
  }
  if (typeof input.githubBranch === 'string' && input.githubBranch.trim()) {
    payload.githubBranch = input.githubBranch.trim().slice(0, 100);
  }
  if (typeof input.githubPath === 'string' && input.githubPath.trim()) {
    payload.githubPath = input.githubPath.trim().slice(0, 240);
  }
  if (typeof input.customDomain === 'string' && input.customDomain.trim()) {
    payload.customDomain = input.customDomain.trim().toLowerCase().slice(0, 253);
  }
  if (typeof input.domainVerified === 'boolean') {
    payload.domainVerified = input.domainVerified;
  }
  if (typeof input.domainVerifyToken === 'string' && input.domainVerifyToken.trim()) {
    payload.domainVerifyToken = input.domainVerifyToken.trim().slice(0, 32);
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
      sourceType: payload.sourceType as SiteSourceType | undefined,
      sourceUrl: typeof payload.sourceUrl === 'string' ? payload.sourceUrl : undefined,
      githubRepo: typeof payload.githubRepo === 'string' ? payload.githubRepo : undefined,
      githubBranch: typeof payload.githubBranch === 'string' ? payload.githubBranch : undefined,
      githubPath: typeof payload.githubPath === 'string' ? payload.githubPath : undefined,
      customDomain: typeof payload.customDomain === 'string' ? payload.customDomain : undefined,
      domainVerified:
        typeof payload.domainVerified === 'boolean' ? payload.domainVerified : undefined,
      domainVerifyToken:
        typeof payload.domainVerifyToken === 'string' ? payload.domainVerifyToken : undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCloudSite(
  slug: string,
  patch: Partial<
    Pick<
      CreateSiteInput,
      | 'title'
      | 'description'
      | 'category'
      | 'html'
      | 'isPublic'
      | 'sourceType'
      | 'sourceUrl'
      | 'githubRepo'
      | 'githubBranch'
      | 'githubPath'
      | 'customDomain'
      | 'domainVerified'
      | 'domainVerifyToken'
    >
  >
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
  if (patch.sourceType && ALLOWED_SOURCE_TYPES.includes(patch.sourceType)) {
    updatePayload.sourceType = patch.sourceType;
  }
  if (typeof patch.sourceUrl === 'string') {
    updatePayload.sourceUrl = patch.sourceUrl.trim().slice(0, 500);
  }
  if (typeof patch.githubRepo === 'string') {
    updatePayload.githubRepo = patch.githubRepo.trim().slice(0, 140);
  }
  if (typeof patch.githubBranch === 'string') {
    updatePayload.githubBranch = patch.githubBranch.trim().slice(0, 100);
  }
  if (typeof patch.githubPath === 'string') {
    updatePayload.githubPath = patch.githubPath.trim().slice(0, 240);
  }
  if (typeof patch.customDomain === 'string') {
    updatePayload.customDomain = patch.customDomain.trim().toLowerCase().slice(0, 253);
  }
  if (typeof patch.domainVerified === 'boolean') {
    updatePayload.domainVerified = patch.domainVerified;
  }
  if (typeof patch.domainVerifyToken === 'string') {
    updatePayload.domainVerifyToken = patch.domainVerifyToken.trim().slice(0, 32);
  }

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
