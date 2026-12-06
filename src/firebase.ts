import { deleteApp, initializeApp } from 'firebase/app';
import { createUserWithEmailAndPassword, deleteUser, getAuth, GoogleAuthProvider, signOut, updateProfile } from 'firebase/auth';
import { getStorage } from 'firebase/storage';
import {
  doc,
  getDocFromServer,
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

function createFirestoreInstance() {
  try {
    return initializeFirestore(
      app,
      {
        experimentalForceLongPolling: true,
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch (err) {
    console.warn('Persistent local cache tidak tersedia, beralih ke memory cache:', err);
    return initializeFirestore(
      app,
      {
        experimentalForceLongPolling: true,
        localCache: memoryLocalCache(),
      },
      firebaseConfig.firestoreDatabaseId
    );
  }
}

export const db = createFirestoreInstance();
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
export const storage = getStorage(app);

export interface AgentRegisteredMemberInput {
  nama: string;
  username: string;
  no_wa: string;
  email?: string;
  password: string;
  wilayah: string;
  agen_id: string;
  agen_kode: string;
  agentApplication?: { kecamatan: string; catatan?: string };
}

/**
 * Creates a member account without replacing the currently signed-in agent.
 * The secondary Firebase app is short-lived and its Auth session is signed out
 * before it is disposed.
 */
export async function createAgentRegisteredMember(input: AgentRegisteredMemberInput) {
  const phoneDigits = input.no_wa.replace(/\D/g, '');
  const normalizedPhone = phoneDigits.startsWith('0')
    ? `62${phoneDigits.slice(1)}`
    : phoneDigits.startsWith('62')
      ? phoneDigits
      : `62${phoneDigits}`;
  const username = input.username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  const authEmail = `wa.${normalizedPhone}@member.sagitariusparcel.com`;
  const secondaryApp = initializeApp(
    firebaseConfig,
    `agent-registration-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );
  const secondaryAuth = getAuth(secondaryApp);
  let createdUser: Awaited<ReturnType<typeof createUserWithEmailAndPassword>>['user'] | null = null;

  try {
    const credential = await createUserWithEmailAndPassword(
      secondaryAuth,
      authEmail,
      input.password
    );
    createdUser = credential.user;
    await updateProfile(credential.user, { displayName: input.nama.trim() });

    const memberDb = initializeFirestore(
      secondaryApp,
      { experimentalForceLongPolling: true, localCache: memoryLocalCache() },
      firebaseConfig.firestoreDatabaseId
    );
    const batch = writeBatch(memberDb);
    const now = serverTimestamp();
    batch.set(doc(memberDb, 'users', credential.user.uid), {
      uid: credential.user.uid,
      nama: input.nama.trim().slice(0, 100),
      username,
      no_wa: input.no_wa.trim().slice(0, 20),
      email: (input.email || '').trim().toLowerCase().slice(0, 150),
      role: 'member',
      wilayah: input.wilayah,
      agen_id: input.agen_id,
      kode_agen: input.agen_kode,
      createdAt: now,
      updatedAt: now,
    });
    batch.set(doc(memberDb, 'login_aliases', `wa_${normalizedPhone}`), {
      uid: credential.user.uid,
      auth_email: authEmail,
      alias_type: 'wa',
      createdAt: now,
      updatedAt: now,
    });
    batch.set(doc(memberDb, 'login_aliases', `u_${username}`), {
      uid: credential.user.uid,
      auth_email: authEmail,
      alias_type: 'username',
      createdAt: now,
      updatedAt: now,
    });
    if (input.agentApplication) {
      batch.set(doc(memberDb, 'agent_applications', credential.user.uid), {
        applicant_uid: credential.user.uid,
        nama: input.nama.trim().slice(0, 100),
        username,
        no_wa: input.no_wa.trim().slice(0, 20),
        ...(input.email ? { email: input.email.trim().toLowerCase().slice(0, 150) } : {}),
        wilayah: input.wilayah,
        kecamatan: input.agentApplication.kecamatan.trim().slice(0, 80),
        ...(input.agentApplication.catatan
          ? { catatan: input.agentApplication.catatan.trim().slice(0, 300) }
          : {}),
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      });
      batch.set(doc(memberDb, 'notifications', `agent-application-${credential.user.uid}`), {
        recipient_type: 'admin',
        recipient_uid: 'staff_admin',
        wilayah: input.wilayah,
        kategori: 'pendaftaran_agen',
        judul: 'Pendaftaran Agen Baru Masuk',
        pesan: `${input.nama.trim()} (${input.no_wa.trim()}) didaftarkan oleh Admin sebagai calon agen wilayah ${input.wilayah} — ${input.agentApplication.kecamatan.trim()}.`,
        tautan_view: 'operasional',
        tautan_tab: 'users',
        sender_uid: credential.user.uid,
        sender_nama: input.nama.trim(),
        is_read: false,
        createdAt: now,
        updatedAt: now,
      });
    }
    await batch.commit();
    return {
      uid: credential.user.uid,
      authEmail,
      nama: input.nama.trim(),
      no_wa: input.no_wa.trim(),
      wilayah: input.wilayah,
    };
  } catch (err) {
    if (createdUser) {
      try {
        await deleteUser(createdUser);
      } catch {
        // Preserve the original registration failure.
      }
    }
    throw err;
  } finally {
    await signOut(secondaryAuth).catch(() => undefined);
    await deleteApp(secondaryApp).catch(() => undefined);
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function getFirestoreErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code || '');
  }
  const msg = error instanceof Error ? error.message : String(error);
  const lower = msg.toLowerCase();
  if (lower.includes('missing or insufficient permissions') || lower.includes('permission-denied')) {
    return 'permission-denied';
  }
  if (lower.includes('unauthenticated')) {
    return 'unauthenticated';
  }
  if (lower.includes('client is offline') || lower.includes('unavailable')) {
    return 'unavailable';
  }
  if (lower.includes('failed-precondition')) {
    return 'failed-precondition';
  }
  if (lower.includes('not-found')) {
    return 'not-found';
  }
  return 'unknown';
}

export function isPermissionDeniedError(error: unknown): boolean {
  const code = getFirestoreErrorCode(error);
  return code === 'permission-denied' || code === 'unauthenticated';
}

export function getFriendlyFirestoreErrorMessage(error: unknown): string {
  const code = getFirestoreErrorCode(error);
  switch (code) {
    case 'permission-denied':
      return 'Akses ditolak: Anda tidak memiliki kewenangan untuk membaca atau mengubah data tersebut.';
    case 'unauthenticated':
      return 'Sesi login Anda tidak aktif. Silakan masuk kembali terlebih dahulu.';
    case 'unavailable':
      return 'Koneksi ke server database sedang terganggu atau offline. Periksa jaringan Anda lalu coba lagi.';
    case 'failed-precondition':
      return 'Operasi tidak dapat diproses karena kondisi data atau indeks database belum terpenuhi.';
    case 'not-found':
      return 'Data yang diminta tidak ditemukan atau sudah tidak tersedia.';
    case 'already-exists':
      return 'Data dengan identitas tersebut sudah terdaftar sebelumnya.';
    case 'resource-exhausted':
      return 'Batas permintaan server sementara tercapai. Silakan tunggu beberapa saat lalu coba lagi.';
    default:
      return 'Terjadi kendala saat memproses permintaan data. Silakan muat ulang atau coba beberapa saat lagi.';
  }
}

export function buildFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  const rawMessage = error instanceof Error ? error.message : String(error);
  return {
    error: rawMessage,
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
}

export function reportFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  const errInfo = buildFirestoreErrorInfo(error, operationType, path);
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  return errInfo;
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo = reportFirestoreError(error, operationType, path);
  throw new Error(JSON.stringify(errInfo));
}

export async function getCurrentIdToken(forceRefresh = false): Promise<string | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Koneksi Firestore terputus atau konfigurasi Firebase belum valid.');
    }
  }
}

void testConnection();
