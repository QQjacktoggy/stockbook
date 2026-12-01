window.stockLedgerFirebaseConfig = {
  projectId: "jackstock-ed2d2",
  appId: "1:336245622495:web:b0ce4f703bc71750628b6a",
  storageBucket: "jackstock-ed2d2.firebasestorage.app",
  apiKey: "AIzaSyDOSUsz5e7VlPl7_NXn_N5l_MOLPxAePKo",
  // On the B site, Google sign-in runs on B's own domain (Firebase Hosting serves /__/auth/handler there).
  // Phone browsers block the cross-site storage the firebaseapp.com helper needs, which cancels popups and redirects.
  // Needs https://jackstock-ed2d2-b.web.app/__/auth/handler in the OAuth client's authorized redirect URIs.
  authDomain: location.hostname === "jackstock-ed2d2-b.web.app" ? "jackstock-ed2d2-b.web.app" : "jackstock-ed2d2.firebaseapp.com",
  messagingSenderId: "336245622495",
  measurementId: "G-SKCCP97B6X"
};


