// Import Firebase Auth instance and Firestore database instance from your config file
import { auth, db } from './firebase-config.js';
// Import Firebase Auth listener to detect when a user is signed in
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
// Import Firestore functions:
// - collection & getDocs: read multiple documents inside a collection (e.g., all guitars in "Gibson")
// - doc & getDoc & setDoc: read/write specific documents by path (e.g., "carts/{userId}")
import { collection, doc, getDoc, getDocs, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// Arrays holding guitars fetched from each brand collection in Firestore
let gibsonGuitars = [];
let fenderGuitars = [];
let epiphoneGuitars = [];
let kramerGuitars = [];
let prsGuitars = [];

// Array holding the current user's cart items ({ id, brand, name, price, img, quantity })
let cartItems = [];

// Tracks whether a search filter is currently hiding brand/featured sections
let isSearchFiltered = false;

// Holds the latest catalog counts summary so Botpress can read it whenever ready
let latestCatalogCounts = null;

const BRAND_SECTIONS = {
  gibson: 'Gibson',
  fender: 'Fender',
  epiphone: 'Epiphone',
  kramer: 'Kramer',
  prs: 'PRS',
  'prs guitars': 'PRS'
};

function detectBrand(guitarName, docId) {
  let text = `${guitarName || ''} ${docId || ''}`.toLowerCase();
  if (text.includes('gibson')) return 'Gibson';
  if (text.includes('fender') || text.includes('squier')) return 'Fender';
  if (text.includes('epiphone')) return 'Epiphone';
  if (text.includes('kramer')) return 'Kramer';
  if (text.includes('prs')) return 'PRS';
  return 'Other';
}

// Combines all 5 brand arrays into one flat list (used for New Arrivals & Best Sellers)
function getAllGuitars() {
  return [
    ...gibsonGuitars,
    ...fenderGuitars,
    ...epiphoneGuitars,
    ...kramerGuitars,
    ...prsGuitars
  ];
}

function normalizeSearchText(value = '') {
  return String(value).toLowerCase().trim().replace(/\s+/g, ' ');
}

function detectSearchedBrand(query = '') {
  const q = normalizeSearchText(query);
  if (!q) return null;
  if (BRAND_SECTIONS[q]) return BRAND_SECTIONS[q];

  const matchedKey = Object.keys(BRAND_SECTIONS).find((key) => q.includes(key));
  return matchedKey ? BRAND_SECTIONS[matchedKey] : null;
}

function scrollToBrandLogo(brandName) {
  const section = document.getElementById(brandName);
  if (!section) return;

  const logo = section.querySelector('.brand-logo') || section;
  const header = document.getElementById('top_header');
  const headerOffset = (header ? header.offsetHeight : 80) + 20;
  const targetY = logo.getBoundingClientRect().top + window.scrollY - headerOffset;

  window.scrollTo({
    top: Math.max(0, targetY),
    behavior: 'smooth'
  });
}

function findDirectGuitarMatch(query, allMatches = []) {
  const q = normalizeSearchText(query);
  if (!q || !Array.isArray(allMatches) || allMatches.length === 0) return null;

  const exactMatch = allMatches.find((guitar) => {
    const name = normalizeSearchText(guitar.name || '');
    const id = normalizeSearchText(guitar.id || '');
    return name === q || id === q;
  });
  if (exactMatch) return exactMatch;

  return allMatches.length === 1 ? allMatches[0] : null;
}

// Builds a summary object of total, per-brand, and featured guitar counts
function buildCatalogSummary(totalDocs) {
  let allGuitars = getAllGuitars();
  return {
    total: totalDocs,
    byBrand: {
      Gibson: gibsonGuitars.length,
      Fender: fenderGuitars.length,
      Epiphone: epiphoneGuitars.length,
      Kramer: kramerGuitars.length,
      PRS: prsGuitars.length
    },
    newArrivalsCount: allGuitars.filter(g => g.isNew).length,
    bestSellersCount: allGuitars.filter(g => g.isBestSeller).length
  };
}

// Syncs catalog counts to Botpress webchat user data (and window.guitarentCatalogCounts)
function pushCatalogCountsToBotpress(summary) {
  if (!summary) return;
  latestCatalogCounts = summary;
  window.guitarentCatalogCounts = summary;

  const client =
    (window.guitarentWebchat && window.guitarentWebchat.client) ||
    (window.botpress && window.botpress.client) ||
    null;

  if (client && typeof client.setUserData === 'function') {
    client.setUserData({ catalogCounts: summary });
    console.log("Pushed catalogCounts via client.setUserData:", summary);
  }

  const webchatClient = window.botpress || window.guitarentWebchat;
  if (webchatClient && typeof webchatClient.updateUser === 'function') {
    webchatClient.updateUser({
      data: { catalogCounts: summary }
    });
  }
}

window.syncGuitarentCatalogCounts = function () {
  if (latestCatalogCounts || window.guitarentCatalogCounts) {
    pushCatalogCountsToBotpress(latestCatalogCounts || window.guitarentCatalogCounts);
  }
};

window.getGuitarentCatalogContextLine = function () {
  const counts = window.guitarentCatalogCounts || latestCatalogCounts;
  if (!counts || typeof counts.total !== "number") return "";

  const brands = counts.byBrand || {};
  const brandParts = Object.entries(brands).map(([name, qty]) => `${name}: ${qty}`);
  const brandSummary = brandParts.length ? brandParts.join(", ") : "none listed";

  return `[Live Guitarent Catalog Data — Total: ${counts.total}; By Brand: ${brandSummary}; New Arrivals: ${counts.newArrivalsCount ?? 0}; Best Sellers: ${counts.bestSellersCount ?? 0}]`;
};

// Re-syncs counts once Botpress finishes initializing if Firestore loaded first
if (window.botpress && typeof window.botpress.on === 'function') {
  window.botpress.on('webchat:initialized', () => {
    if (latestCatalogCounts) {
      pushCatalogCountsToBotpress(latestCatalogCounts);
    }
  });
}

// Makes sure price and quantity are always numbers (prevents string bugs like "1" + 1 = "11")
function normalizeCartItems(items) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => ({
    ...item,
    price: Number(item.price) || 0,
    quantity: Number(item.quantity) || 1
  }));
}

// Saves a local backup of the cart in browser localStorage so other pages/loads can read it quickly
function syncLocalCartCache(items) {
  localStorage.setItem('guitarentCart', JSON.stringify(items));
  localStorage.setItem('cart', JSON.stringify(items));
}

// ============================================================================
// [PUTS DATA OUT TO WEBSITE] Updates the Cart (X) badge in the navbar
// ============================================================================
function updateCartBadge(items = cartItems) {
  let totalQty = items.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);
  let badge = document.getElementById('cart-count');
  if (badge) {
    badge.textContent = totalQty;
  }
}

// ============================================================================
// [GETS DATA FROM FIRESTORE] Reads the signed-in user's cart from "carts/{uid}"
// ============================================================================
async function loadCartFromFirestore(uid) {
  if (!uid) return;
  try {
    let cartRef = doc(db, 'carts', uid);
    let cartSnap = await getDoc(cartRef);

    if (cartSnap.exists()) {
      let data = cartSnap.data();
      cartItems = normalizeCartItems(data.items);
    } else {
      cartItems = [];
    }

    syncLocalCartCache(cartItems);
    updateCartBadge(cartItems);
  } catch (error) {
    console.error("Failed to load user cart:", error.code, error.message);
  }
}

// ============================================================================
// [WRITES DATA TO FIRESTORE] Links and saves user cart items to "carts/{uid}"
// ============================================================================
async function saveCartToFirestore(uid, items) {
  if (!uid) return;
  try {
    let cartRef = doc(db, 'carts', uid);
    await setDoc(cartRef, {
      userId: uid,
      items: items,
      updatedAt: serverTimestamp()
    }, { merge: true });
  } catch (error) {
    console.error("Failed to save cart to Firestore:", error.code, error.message);
  }
}

// Runs once the HTML document is parsed
document.addEventListener('DOMContentLoaded', () => {
  cartItems = [];
  updateCartBadge(cartItems);
  setupSearch();
  setupBrandNavLinks();
  setupChatWidget();

  onAuthStateChanged(auth, async (user) => {
    cartItems = [];
    syncLocalCartCache(cartItems);
    updateCartBadge(cartItems);

    if (!user) {
      window.location.href = 'Sign_in.html';
      return;
    }

    let authContainer = document.getElementById('nav-auth-container');
    if (authContainer) {
      let displayName = user.displayName ? user.displayName.split(' ')[0] : user.email.split('@')[0];
      authContainer.innerHTML = `
        <a href="profile.html" id="button" style="background-color: #d4a853; color: #3b240b;">
          ${displayName}
        </a>
      `;
    }

    await loadCartFromFirestore(user.uid);
    await loadCatalogFromFirestore();
  });
});

// ============================================================================
// [GETS DATA FROM FIRESTORE] Reads all guitars from each brand collection
// ============================================================================
async function loadCatalogFromFirestore() {
  try {
    gibsonGuitars = [];
    fenderGuitars = [];
    epiphoneGuitars = [];
    kramerGuitars = [];
    prsGuitars = [];

    let brandSources = [
      { name: 'Gibson', targetArray: gibsonGuitars },
      { name: 'Fender', targetArray: fenderGuitars },
      { name: 'Epiphone', targetArray: epiphoneGuitars },
      { name: 'Kramer', targetArray: kramerGuitars },
      { name: 'PRS', targetArray: prsGuitars }
    ];

    let totalDocs = 0;

    for (let source of brandSources) {
      let querySnapshot = await getDocs(collection(db, source.name));
      totalDocs += querySnapshot.size;

      querySnapshot.docs.forEach((docSnap) => {
        let data = docSnap.data();

        // Handles both boolean true and string "true" in Firestore
        let isNewFlag = data.new === true || data.new === "true" || data.isNew === true || data.isNew === "true";
        let isBestSellerFlag = data.bestSeller === true || data.bestSeller === "true" || data.isBestSeller === true || data.isBestSeller === "true";

        let guitarObj = {
          id: docSnap.id,
          brand: source.name,
          name: data.name || "Unnamed Guitar",
          price: Number(data.price) || 0,
          image: data.url || data.image || "",
          description: data.desc || data.description || "",
          isNew: isNewFlag,
          isBestSeller: isBestSellerFlag
        };

        source.targetArray.push(guitarObj);
      });
    }

    window.guitarentCatalog = getAllGuitars();
    console.log("Firestore returned total documents count:", totalDocs);

    if (totalDocs === 0) {
      console.warn("No documents found across brand collections.");
      return;
    }

    renderAllBrands();
    renderFeaturedSections();

    let catalogSummary = buildCatalogSummary(totalDocs);
    pushCatalogCountsToBotpress(catalogSummary);
    console.log("Synced catalog counts for chatbot:", catalogSummary);
  } catch (error) {
    console.error("Failed to fetch guitars from Firestore:", error.code, error.message);
    alert("Database error: " + error.message);
  }
}

// ============================================================================
// [PUTS DATA OUT TO WEBSITE] Creates DOM cards for one brand and inserts them
// ============================================================================
function renderBrandSection(brandName, guitarArray) {
  let section = document.getElementById(brandName);
  if (!section) return;

  let grid = section.querySelector('.product-grid');
  if (!grid) return;

  grid.innerHTML = '';

  if (guitarArray.length === 0) {
    section.style.display = 'none';
    return;
  }

  section.style.display = 'block';

  guitarArray.forEach((guitar) => {
    let card = document.createElement('div');
    card.className = 'product-card';
    card.addEventListener('click', () => selectProduct(guitar));

    let img = document.createElement('img');
    img.src = guitar.image;
    img.alt = guitar.name;

    let title = document.createElement('h3');
    title.title = guitar.name;
    title.textContent = guitar.name;

    let price = document.createElement('p');
    price.textContent = `$${guitar.price.toLocaleString()}`;

    card.appendChild(img);
    card.appendChild(title);
    card.appendChild(price);
    grid.appendChild(card);
  });
}

// [PUTS DATA OUT TO WEBSITE] Renders all 5 brand sections on the main page
function renderAllBrands() {
  renderBrandSection('Gibson', gibsonGuitars);
  renderBrandSection('Fender', fenderGuitars);
  renderBrandSection('Epiphone', epiphoneGuitars);
  renderBrandSection('Kramer', kramerGuitars);
  renderBrandSection('PRS', prsGuitars);
}

// ============================================================================
// [PUTS DATA OUT TO WEBSITE] Renders New Arrivals & Best Sellers grids
// ============================================================================
function renderFeaturedSections() {
  let allGuitars = getAllGuitars();

  let createFeaturedCard = (guitar, badgeText, badgeClass) => {
    let card = document.createElement('div');
    card.className = 'featured-card';
    card.addEventListener('click', () => selectProduct(guitar));

    let badge = document.createElement('span');
    badge.className = `badge ${badgeClass}`;
    badge.textContent = badgeText;

    let img = document.createElement('img');
    img.src = guitar.image;
    img.alt = guitar.name;

    let title = document.createElement('h3');
    title.textContent = guitar.name;

    let price = document.createElement('p');
    price.className = 'price';
    price.textContent = `$${guitar.price.toLocaleString()}`;

    card.appendChild(badge);
    card.appendChild(img);
    card.appendChild(title);
    card.appendChild(price);
    return card;
  };

  let newItems = allGuitars.filter(g => g.isNew);
  let hotItems = allGuitars.filter(g => g.isBestSeller);

  console.log(`New Arrivals (${newItems.length}):`, newItems.map(g => `${g.brand} - ${g.name}`));
  console.log(`Best Sellers (${hotItems.length}):`, hotItems.map(g => `${g.brand} - ${g.name}`));

  let newArrivalsGrid = document.getElementById('new-arrivals-grid');
  if (newArrivalsGrid) {
    newArrivalsGrid.innerHTML = '';
    newItems.forEach(g => newArrivalsGrid.appendChild(createFeaturedCard(g, 'NEW', 'badge-new')));
  }

  let bestSellersGrid = document.getElementById('best-sellers-grid');
  if (bestSellersGrid) {
    bestSellersGrid.innerHTML = '';
    hotItems.forEach(g => bestSellersGrid.appendChild(createFeaturedCard(g, 'HOT', 'badge-hot')));
  }
}

// Saves clicked guitar and opens product.html with id and brand in the URL query string
function selectProduct(guitar) {
  localStorage.setItem('selectedProduct', JSON.stringify(guitar));
  localStorage.setItem('selectedProductId', guitar.id);
  window.location.href = `product.html?id=${encodeURIComponent(guitar.id)}&brand=${encodeURIComponent(guitar.brand)}`;
}

function setupSearch() {
  let searchToggleBtn = document.getElementById('search-toggle-btn');
  let searchModal = document.getElementById('search-modal');
  let closeSearchBtn = document.getElementById('close-search-btn');
  let searchForm = document.getElementById('search-form');
  let searchInput = document.getElementById('search-input');

  if (searchToggleBtn && searchModal) {
    searchToggleBtn.addEventListener('click', () => {
      searchModal.classList.remove('hidden');
      if (searchInput) searchInput.focus();
    });
  }

  if (closeSearchBtn && searchModal) {
    closeSearchBtn.addEventListener('click', () => {
      searchModal.classList.add('hidden');
    });
  }

  if (searchForm) {
    searchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      let rawQuery = searchInput ? searchInput.value.trim() : '';
      let query = rawQuery.toLowerCase();

      if (searchModal) searchModal.classList.add('hidden');

      let featuredSection = document.querySelector('.featured-section');
      if (!query) {
        isSearchFiltered = true;
        clearSearchFilter();
        return;
      }

      let brandMap = {
        Gibson: gibsonGuitars,
        Fender: fenderGuitars,
        Epiphone: epiphoneGuitars,
        Kramer: kramerGuitars,
        PRS: prsGuitars
      };

      let matchesByBrand = {};
      let allMatches = [];

      Object.entries(brandMap).forEach(([brandName, guitars]) => {
        let matches = guitars.filter(g =>
          g.name.toLowerCase().includes(query) ||
          g.brand.toLowerCase().includes(query)
        );
        matchesByBrand[brandName] = matches;
        allMatches.push(...matches);
      });

      let directMatch = findDirectGuitarMatch(rawQuery, allMatches);
      if (directMatch) {
        selectProduct(directMatch);
        return;
      }

      let matchedBrand = detectSearchedBrand(rawQuery);

      isSearchFiltered = true;
      if (featuredSection) featuredSection.style.display = 'none';

      Object.entries(brandMap).forEach(([brandName, guitars]) => {
        if (matchedBrand) {
          // Single out only the searched brand and keep its guitars rendered
          renderBrandSection(brandName, brandName === matchedBrand ? guitars : []);
        } else {
          renderBrandSection(brandName, matchesByBrand[brandName]);
        }
      });

      if (matchedBrand) {
        scrollToBrandLogo(matchedBrand);
      }
    });
  }
}

function clearSearchFilter() {
  if (!isSearchFiltered) return;
  isSearchFiltered = false;

  let searchInput = document.getElementById('search-input');
  if (searchInput) searchInput.value = '';

  let featuredSection = document.querySelector('.featured-section');
  if (featuredSection) featuredSection.style.display = '';

  renderAllBrands();
}

function setupBrandNavLinks() {
  let brandIds = ['Gibson', 'Fender', 'Epiphone', 'Kramer', 'PRS'];
  let navLinks = document.querySelectorAll('.nav-links a[href^="#"]');

  navLinks.forEach((link) => {
    let targetId = link.getAttribute('href').slice(1);
    if (!brandIds.includes(targetId)) return;

    link.addEventListener('click', (e) => {
      if (!isSearchFiltered) return;
      e.preventDefault();
      clearSearchFilter();

      let targetSection = document.getElementById(targetId);
      if (targetSection) {
        targetSection.scrollIntoView({ behavior: 'smooth' });
      }
    });
  });

  // Reset search filter and return to #hero when clicking the Guitarent logo
  let logoLink = document.querySelector('a.logo[href="#hero"], a.logo');
  if (logoLink) {
    logoLink.addEventListener('click', (e) => {
      if (!isSearchFiltered) return;
      e.preventDefault();
      clearSearchFilter();

      let heroSection = document.getElementById('hero');
      if (heroSection) {
        heroSection.scrollIntoView({ behavior: 'smooth' });
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  }
}

function setupChatWidget() {
  let openChatBtn = document.getElementById('open-chat-btn');
  let closeChatBtn = document.getElementById('close-chat-btn');
  let chatWidget = document.getElementById('chat-widget-container');

  if (openChatBtn && chatWidget) {
    openChatBtn.addEventListener('click', () => {
      chatWidget.classList.toggle('hidden');
    });
  }

  if (closeChatBtn && chatWidget) {
    closeChatBtn.addEventListener('click', () => {
      chatWidget.classList.add('hidden');
    });
  }
}