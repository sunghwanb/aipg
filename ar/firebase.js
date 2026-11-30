/* GitHub Pages에는 PHP 서버가 없어 Firebase(인증 + Firestore)를 서버로 쓴다. index.html과 같은 프로젝트.
   apiKey는 공개돼도 되는 값이고, 접근 권한은 Firestore 보안 규칙(../firestore.rules)이 정한다. */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js';
import { getAuth, signInAnonymously, signInWithEmailAndPassword, signOut, onAuthStateChanged }
  from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js';
import { getFirestore, doc, getDoc } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyBh8KVIP5zsKAxURYJM4qh8d9cKMRyYjh8',
  authDomain: 'worksheet-f7a63.firebaseapp.com',
  projectId: 'worksheet-f7a63',
  storageBucket: 'worksheet-f7a63.firebasestorage.app',
  messagingSenderId: '356412174716',
  appId: '1:356412174716:web:faa71b37d2ce5f852674f9'
};

/** 앱 이름마다 로그인 상태가 따로 저장된다. 주문자(익명)와 관리자, index.html의 로그인이 서로 안 섞이게 나눈다 */
export function connect(name) {
  const app = initializeApp(firebaseConfig, name);
  return { auth: getAuth(app), db: getFirestore(app) };
}

export function explain(error) {
  const code = error?.code || '';
  if (code === 'permission-denied') return '권한이 없습니다. Firebase의 Firestore 보안 규칙 설정을 확인해 주세요.';
  if (code === 'unavailable') return '서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.';
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found' || code === 'auth/invalid-email') return '이메일 또는 비밀번호가 틀렸습니다.';
  if (code === 'auth/too-many-requests') return '로그인을 너무 많이 시도했습니다. 잠시 뒤에 다시 해 주세요.';
  if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') return 'Firebase 콘솔에서 익명 로그인과 이메일/비밀번호 로그인을 켜 주세요.';
  if (code) return `요청을 처리하지 못했습니다. (${code})`;
  return error?.message || '요청을 처리하지 못했습니다.';
}

export async function anonymousUser(fb) {
  await fb.auth.authStateReady();
  return fb.auth.currentUser || (await signInAnonymously(fb.auth)).user;
}

// ---------- 관리자: admins/{uid} 문서가 있는 계정만 ----------
const isAdmin = async (fb, user) => !!user && !user.isAnonymous && (await getDoc(doc(fb.db, 'admins', user.uid))).exists();

export function watchAdmin(fb, callback) {
  onAuthStateChanged(fb.auth, async user => {
    let ok = false;
    try { ok = await isAdmin(fb, user); } catch (error) { console.error(error); }
    callback(ok);
  });
}

export async function adminLogin(fb, email, password) {
  try {
    const { user } = await signInWithEmailAndPassword(fb.auth, email.trim(), password);
    if (await isAdmin(fb, user)) return;
    await signOut(fb.auth);
    throw new Error(`관리자로 등록되지 않은 계정입니다. Firestore의 admins 컬렉션에 문서 ID "${user.uid}"를 추가해 주세요.`);
  } catch (error) {
    if (fb.auth.currentUser) await signOut(fb.auth);
    throw new Error(explain(error));
  }
}

export const adminLogout = fb => signOut(fb.auth);
