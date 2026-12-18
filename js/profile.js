import { auth, db, handleLogout, syncCartBadge } from './firebase-config.js';
import { onAuthStateChanged, updateProfile } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  serverTimestamp,
  collection,
  query,
  where,
  getDocs
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

let currentUser = null;

// Runs once profile.html finishes loading
document.addEventListener('DOMContentLoaded', () => {
  const nameInput = document.getElementById('profile-fullname');
  const emailInput = document.getElementById('profile-email');
  const phoneInput = document.getElementById('profile-phone');
  const addressInput = document.getElementById('profile-address');
  const displayNameEl = document.getElementById('display-name');
  const displayEmailEl = document.getElementById('display-email');
  const avatarInitialsEl = document.getElementById('avatar-initials');
  const profileForm = document.getElementById('profile-form');
  const logoutBtn = document.getElementById('logout-btn');
  const ordersListEl = document.getElementById('orders-list');

  // ============================================================================
  // [WRITES DATA TO FIRESTORE] Saves profile changes to Auth and "users/{uid}"
  // ============================================================================
  if (profileForm) {
    profileForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!currentUser) return;

      const newName = nameInput ? nameInput.value.trim() : '';
      const email = emailInput ? emailInput.value.trim() : (currentUser.email || '');
      const rawPhone = phoneInput ? phoneInput.value.replace(/\D/g, '') : '';
      const phoneValue = rawPhone ? Number(rawPhone) : null;
      const shippingAddress = addressInput ? addressInput.value.trim() : '';

      if (!newName) {
        alert('Please enter your full name.');
        return;
      }

      if (phoneValue !== null && !Number.isSafeInteger(phoneValue)) {
        alert('Please enter a valid phone number.');
        return;
      }

      try {
        await updateProfile(currentUser, { displayName: newName });

        const userRef = doc(db, 'users', currentUser.uid);
        await setDoc(userRef, {
          fullName: newName,
          email: email,
          phone: phoneValue,
          shippingAddress: shippingAddress,
          updatedAt: serverTimestamp()
        }, { merge: true });

        renderIdentityUI(newName, email, displayNameEl, displayEmailEl, avatarInitialsEl);
        alert('Profile updated successfully!');
      } catch (error) {
        console.error('Profile update failed:', error);
        alert('Failed to update profile: ' + error.message);
      }
    });
  }

  if (logoutBtn) {
    logoutBtn.addEventListener('click', handleLogout);
  }

  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      currentUser = null;
      window.location.href = 'Sign_in.html';
      return;
    }

    currentUser = user;

    const fallbackName = user.displayName || 'Guitarist';
    const fallbackEmail = user.email || 'user@guitarent.com';

    if (nameInput) nameInput.value = fallbackName;
    if (emailInput) {
      emailInput.value = fallbackEmail;
      emailInput.readOnly = true;
    }
    if (addressInput) addressInput.value = '';
    renderIdentityUI(fallbackName, fallbackEmail, displayNameEl, displayEmailEl, avatarInitialsEl);

    await syncCartBadge(user.uid);
    await loadUserProfile(user.uid, nameInput, emailInput, phoneInput, addressInput, displayNameEl, displayEmailEl, avatarInitialsEl);
    await loadOrderHistory(user.uid);
  });
});

// ============================================================================
// [PUTS DATA OUT TO WEBSITE] Updates profile card name, email, and initials
// ============================================================================
function renderIdentityUI(name, email, displayNameEl, displayEmailEl, avatarInitialsEl) {
  const safeName = name || 'Guitarist';
  if (displayNameEl) displayNameEl.textContent = safeName;
  if (displayEmailEl) displayEmailEl.textContent = email || '';
  if (avatarInitialsEl) avatarInitialsEl.textContent = safeName.charAt(0).toUpperCase();
}

// ============================================================================
// [GETS DATA FROM FIRESTORE] Loads saved profile fields from "users/{uid}"
// ============================================================================
async function loadUserProfile(uid, nameInput, emailInput, phoneInput, addressInput, displayNameEl, displayEmailEl, avatarInitialsEl) {
  try {
    const userRef = doc(db, 'users', uid);
    const snap = await getDoc(userRef);
    if (!snap.exists()) return;

    const data = snap.data();
    const resolvedName = data.fullName || (nameInput ? nameInput.value : 'Guitarist');
    const resolvedEmail = data.email || (emailInput ? emailInput.value : '');

    if (nameInput) nameInput.value = resolvedName;
    if (emailInput && resolvedEmail) emailInput.value = resolvedEmail;
    if (phoneInput) {
      phoneInput.value = (data.phone !== null && data.phone !== undefined) ? String(data.phone) : '';
    }
    if (addressInput) {
      addressInput.value = typeof data.shippingAddress === 'string' ? data.shippingAddress : '';
    }

    renderIdentityUI(resolvedName, resolvedEmail, displayNameEl, displayEmailEl, avatarInitialsEl);
  } catch (error) {
    console.error('Failed to load profile from Firestore:', error);
  }
}

// ============================================================================
// [DISPLAY ID HELPER] Formats order IDs on the frontend without changing doc.id
// ============================================================================
function getDisplayOrderId(order = {}) {
  if (order.displayId) return String(order.displayId);
  if (order.orderCode) return String(order.orderCode);
  const cleanId = String(order.id || '').replace(/[^a-zA-Z0-9]/g, '');
  if (!cleanId) return 'ORD-UNKNOWN';
  return `GT-${cleanId.slice(-6).toUpperCase()}`;
}

// ============================================================================
// [GETS DATA FROM FIRESTORE & PUTS DATA OUT TO WEBSITE] Loads & shows orders
// ============================================================================
async function loadOrderHistory(uid) {
  const ordersListEl = document.getElementById('orders-list');
  if (!ordersListEl) return;

  try {
    const ordersQuery = query(collection(db, 'orders'), where('userId', '==', uid));
    const querySnapshot = await getDocs(ordersQuery);

    if (querySnapshot.empty) {
      ordersListEl.innerHTML = '<p class="no-orders">No recent guitar rentals or purchases yet.</p>';
      return;
    }

    const orders = [];
    querySnapshot.forEach((docSnap) => {
      orders.push({ id: docSnap.id, ...docSnap.data() });
    });

    orders.sort((a, b) => {
      const aTime = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
      const bTime = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
      return bTime - aTime;
    });

    ordersListEl.innerHTML = '';
    orders.forEach((order) => {
      const card = document.createElement('div');
      card.className = 'order-item-card';
      card.dataset.orderId = order.id;

      const displayOrderId = getDisplayOrderId(order);
      const total = Number(order.totalAmount || 0).toLocaleString();
      const status = order.status || 'Completed';
      const itemCount = Array.isArray(order.items)
        ? order.items.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0)
        : 0;

      card.innerHTML = `
        <div class="order-header">
          <strong>Order <span class="order-display-id">${displayOrderId}</span></strong>
          <div class="order-actions">
            <span class="order-status">${status}</span>
          </div>
        </div>
        <p class="order-meta">Items: ${itemCount} · Total: $${total}</p>
        ${order.shippingAddress ? `<p class="order-meta">Ship to: ${order.shippingAddress}</p>` : ''}
      `;

      ordersListEl.appendChild(card);
    });
  } catch (error) {
    console.error('Failed to load orders:', error);
    ordersListEl.innerHTML = '<p class="no-orders">Could not load order history right now.</p>';
  }
}