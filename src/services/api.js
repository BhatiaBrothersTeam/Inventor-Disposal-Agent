const API_BASE =
  import.meta.env.VITE_API_URL ||
  `http://${window.location.hostname || '127.0.0.1'}:8000/api`;

const parseApiError = (payload, fallbackMessage) => {
  if (!payload) return fallbackMessage;

  // FastAPI validation errors are often returned as an array in "detail".
  if (Array.isArray(payload.detail)) {
    const first = payload.detail[0];
    if (typeof first === 'string') return first;
    if (first?.msg) return first.msg;
    return fallbackMessage;
  }

  if (typeof payload.detail === 'string') return payload.detail;
  if (typeof payload.error === 'string') return payload.error;
  return fallbackMessage;
};

const API_URL = API_BASE;
const TOKEN_KEY = 'inventory.auth.token';
const DIVISION_KEY = 'inventory.active.division';

const getStoredToken = () => {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
};

// Division/Business tag applied to every shared-agent request.
export const getActiveDivision = () => {
  try {
    return localStorage.getItem(DIVISION_KEY) || '';
  } catch {
    return '';
  }
};

export const setActiveDivision = (division) => {
  try {
    if (division) localStorage.setItem(DIVISION_KEY, division);
    else localStorage.removeItem(DIVISION_KEY);
  } catch {
    /* storage unavailable */
  }
};

const withDivision = (body = {}) => {
  const division = getActiveDivision();
  return division ? { ...body, division } : body;
};

const withAuthHeaders = (token) => ({
  'Content-Type': 'application/json',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

export const fetchUserPassword = async (userId) => {
  const res = await fetch(`${API_URL}/users/${userId}/password`, {
    headers: withAuthHeaders(getStoredToken()),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to load user password'));
  }
  return res.json();
};

export const loginUser = async (email, password) => {
  try {
    const response = await fetch(`${API_BASE}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const payload = await response.json();
    if (!response.ok) {
      return { error: parseApiError(payload, 'Login failed') };
    }
    return payload;
  } catch (error) {
    console.error('Error during login:', error);
    return { error: 'Unable to connect to authentication service' };
  }
};

export const fetchCurrentUser = async (token) => {
  try {
    const response = await fetch(`${API_BASE}/me`, {
      headers: withAuthHeaders(token),
    });
    if (!response.ok) {
      return null;
    }
    return await response.json();
  } catch (error) {
    console.error('Error loading current user:', error);
    return null;
  }
};

export const updateMyProfile = async (payload) => {
  const res = await fetch(`${API_BASE}/me`, {
    method: 'PUT',
    headers: withAuthHeaders(getStoredToken()),
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to update profile'));
  }

  return res.json();
};

export const fetchInventory = async (page = 1, limit = 50, search = '', subsidiary = '') => {
  try {
    const response = await fetch(`${API_URL}/inventory?page=${page}&limit=${limit}&search=${encodeURIComponent(search)}&subsidiary=${encodeURIComponent(subsidiary)}`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!response.ok) throw new Error('Network response was not ok');
    return await response.json();
  } catch (error) {
    console.error('Error fetching inventory:', error);
    // Return mock data wrapper if API is not running yet
    return {
      data: [
        {
          id: 1,
          location: 'Warehouse Alpha',
          agency_brand: 'TechCorp',
          item: 'MBP-L9',
          display_name: 'MacBook Pro 16" M3 Max',
          primary_units_type: 'Boxes',
          primary_stock_unit: 'Each',
          status: 'Active',
          sum_on_hand: 450,
          avg_cost: 2150.00,
          total_cost: 967500.00,
          subsidiary: 'US East',
          product_category: 'Electronics',
          product_segment: 'Laptops',
          inventory_number: 'INV-100201',
        }
      ],
      total: 1,
      page: 1,
      totalPages: 1
    };
  }
};

export const deleteInventoryItem = async (id) => {
  try {
    await fetch(`${API_URL}/inventory/${id}`, {
      method: 'DELETE',
      headers: withAuthHeaders(getStoredToken()),
    });
  } catch (error) {
    console.error('Error deleting item', error);
  }
};

export const addInventoryItem = async (itemData) => {
  try {
    const response = await fetch(`${API_URL}/inventory`, {
      method: 'POST',
      headers: withAuthHeaders(getStoredToken()),
      body: JSON.stringify(itemData)
    });
    if (!response.ok) throw new Error('Failed to add item');
    return await response.json();
  } catch (error) {
    console.error('Error adding inventory item:', error);
    // Return the mock item with a random id if backend fails
    return { ...itemData, id: Date.now() };
  }
};

export const fetchSubsidiaries = async () => {
  try {
    const response = await fetch(`${API_URL}/inventory/subsidiaries`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!response.ok) throw new Error('Network response was not ok');
    return await response.json();
  } catch (error) {
    console.error('Error fetching subsidiaries:', error);
    return [];
  }
};

export const fetchInventoryExportBySubsidiary = async (subsidiary) => {
  try {
    const response = await fetch(`${API_URL}/inventory/export?subsidiary=${encodeURIComponent(subsidiary)}`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!response.ok) throw new Error('Network response was not ok');
    return await response.json();
  } catch (error) {
    console.error('Error fetching inventory export:', error);
    return { data: [] };
  }
};

export const fetchFilterOptions = async () => {
  try {
    const response = await fetch(`${API_URL}/dashboard/filter-options`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!response.ok) throw new Error('Network response was not ok');
    return await response.json();
  } catch (error) {
    console.error('Error fetching filter options:', error);
    return { categories: [], brands: [], subsidiaries: [] };
  }
};

export const fetchBreakdown = async (filters = {}) => {
  const params = new URLSearchParams();
  if (filters.categories?.length) params.set('categories', filters.categories.join(','));
  if (filters.brands?.length) params.set('brands', filters.brands.join(','));
  if (filters.subsidiaries?.length) params.set('subsidiaries', filters.subsidiaries.join(','));
  try {
    const response = await fetch(`${API_URL}/dashboard/breakdown?${params.toString()}`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!response.ok) throw new Error('Network response was not ok');
    return await response.json();
  } catch (error) {
    console.error('Error fetching breakdown:', error);
    return { byCategory: [], byBrand: [], bySubsidiary: [], totalValue: 0, totalUnits: 0, totalItems: 0 };
  }
};

export const fetchSubsidiaryOnHand = async () => {
  try {
    const response = await fetch(`${API_URL}/dashboard/subsidiary-onhand`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!response.ok) throw new Error('Network response was not ok');
    return await response.json();
  } catch (error) {
    console.error('Error fetching subsidiary on-hand:', error);
    return [];
  }
};

export const fetchDashboardStats = async () => {
  try {
    const response = await fetch(`${API_URL}/dashboard-stats`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!response.ok) throw new Error('Network response was not ok');
    return await response.json();
  } catch (error) {
    console.error('Error fetching dashboard stats:', error);
    return null;
  }
};

export const fetchSuppliers = async () => {
  try {
    const response = await fetch(`${API_URL}/suppliers`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!response.ok) throw new Error('Network response was not ok');
    return await response.json();
  } catch (error) {
    console.error('Error fetching suppliers:', error);
    return [];
  }
};

export const fetchCustomers = async () => {
  try {
    const response = await fetch(`${API_URL}/customers`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!response.ok) throw new Error('Network response was not ok');
    return await response.json();
  } catch (error) {
    console.error('Error fetching customers:', error);
    return [];
  }
};

export const addSupplier = async (data) => {
  try {
    const response = await fetch(`${API_URL}/suppliers`, {
      method: 'POST',
      headers: withAuthHeaders(getStoredToken()),
      body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to add supplier');
    return await response.json();
  } catch (error) {
    console.error('Error adding supplier:', error);
    return { ...data, id: Date.now() };
  }
};

export const fetchLeads = async (page = 1, limit = 100, search = '', filters = {}) => {
  try {
    const params = new URLSearchParams({ page, limit, search });
    if (filters.company_name) params.set('company_name', filters.company_name);
    if (filters.city) params.set('city', filters.city);
    if (filters.country) params.set('country', filters.country);
    if (filters.sector_industry) params.set('sector_industry', filters.sector_industry);
    if (filters.product_category) params.set('product_category', filters.product_category);
    if (filters.business_type) params.set('business_type', filters.business_type);
    const response = await fetch(
      `${API_URL}/leads?${params.toString()}`,
      {
        headers: withAuthHeaders(getStoredToken()),
      },
    );
    if (!response.ok) throw new Error('Network response was not ok');
    return await response.json();
  } catch (error) {
    console.error('Error fetching leads:', error);
    return { data: [], total: 0, page, totalPages: 0 };
  }
};

export const fetchLeadFilterOptions = async () => {
  try {
    const response = await fetch(`${API_URL}/leads/filter-options`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!response.ok) throw new Error('Network response was not ok');
    return await response.json();
  } catch (error) {
    console.error('Error fetching lead filter options:', error);
    return {
      company_names: [],
      cities: [],
      countries: [],
      sector_industries: [],
      product_categories: [],
      business_types: [],
    };
  }
};

export const uploadLeads = async (records) => {
  try {
    const response = await fetch(`${API_URL}/leads/upload`, {
      method: 'POST',
      headers: withAuthHeaders(getStoredToken()),
      body: JSON.stringify({ records }),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(parseApiError(payload, 'Failed to upload leads'));
    }
    return payload;
  } catch (error) {
    console.error('Error uploading leads:', error);
    return { error: error.message || 'Failed to upload leads' };
  }
};

// ─── Sales API ──────────────────────────────────────────────────────────────

const buildSalesParams = (filters = {}) => {
  const p = new URLSearchParams();
  if (filters.year) p.set('year', filters.year);
  if (filters.month) p.set('month', filters.month);
  if (filters.division) p.set('division', filters.division);
  if (filters.salesperson) p.set('salesperson', filters.salesperson);
  if (filters.brand) p.set('brand', filters.brand);
  if (filters.search) p.set('search', filters.search);
  return p;
};

export const fetchSalesFilterOptions = async (filters = {}) => {
  try {
    const p = buildSalesParams(filters);
    const res = await fetch(`${API_URL}/sales/filter-options?${p.toString()}`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!res.ok) throw new Error('failed');
    return await res.json();
  } catch (e) {
    console.error('Error fetching sales filter options:', e);
    return { years: [], months: [], divisions: [], salespersons: [], brands: [] };
  }
};

export const fetchSales = async (page = 1, limit = 25, filters = {}) => {
  try {
    const p = buildSalesParams(filters);
    p.set('page', page);
    p.set('limit', limit);
    const res = await fetch(`${API_URL}/sales?${p.toString()}`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!res.ok) throw new Error('failed');
    return await res.json();
  } catch (e) {
    console.error('Error fetching sales:', e);
    return { rows: [], total: 0, page, limit };
  }
};

export const fetchSalesKPIs = async (filters = {}) => {
  try {
    const p = buildSalesParams(filters);
    const res = await fetch(`${API_URL}/sales/kpis?${p.toString()}`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!res.ok) throw new Error('failed');
    return await res.json();
  } catch (e) {
    console.error('Error fetching sales KPIs:', e);
    return { totalAmount: 0, totalQty: 0, totalTransactions: 0, uniqueDocs: 0 };
  }
};

export const fetchSalesTrend = async (filters = {}) => {
  try {
    const p = buildSalesParams(filters);
    const res = await fetch(`${API_URL}/sales/monthly-trend?${p.toString()}`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!res.ok) throw new Error('failed');
    return await res.json();
  } catch (e) {
    console.error('Error fetching sales trend:', e);
    return [];
  }
};

export const fetchSalesByDivision = async (filters = {}) => {
  try {
    const p = buildSalesParams(filters);
    const res = await fetch(`${API_URL}/sales/by-division?${p.toString()}`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!res.ok) throw new Error('failed');
    return await res.json();
  } catch (e) {
    console.error('Error fetching sales by division:', e);
    return [];
  }
};

export const fetchSalesByRep = async (filters = {}) => {
  try {
    const p = buildSalesParams(filters);
    const res = await fetch(`${API_URL}/sales/by-rep?${p.toString()}`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!res.ok) throw new Error('failed');
    return await res.json();
  } catch (e) {
    console.error('Error fetching sales by rep:', e);
    return [];
  }
};

export const fetchSalesByBrand = async (filters = {}) => {
  try {
    const p = buildSalesParams(filters);
    const res = await fetch(`${API_URL}/sales/by-brand?${p.toString()}`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!res.ok) throw new Error('failed');
    return await res.json();
  } catch (e) {
    console.error('Error fetching sales by brand:', e);
    return [];
  }
};

export const fetchSalesTopItems = async (filters = {}) => {
  try {
    const p = buildSalesParams(filters);
    const res = await fetch(`${API_URL}/sales/top-items?${p.toString()}`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!res.ok) throw new Error('failed');
    return await res.json();
  } catch (e) {
    console.error('Error fetching sales top items:', e);
    return [];
  }
};

export const addCustomer = async (data) => {
  try {
    const response = await fetch(`${API_URL}/customers`, {
      method: 'POST',
      headers: withAuthHeaders(getStoredToken()),
      body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to add customer');
    return await response.json();
  } catch (error) {
    console.error('Error adding customer:', error);
    return { ...data, id: Date.now() };
  }
};

// ─── Disposal AI Agent API ──────────────────────────────────────────────────

export const classifyItem = async (sku) => {
  try {
    const res = await fetch(`${API_URL}/classify`, {
      method: 'POST',
      headers: withAuthHeaders(getStoredToken()),
      body: JSON.stringify(withDivision({ sku })),
    });
    if (!res.ok) throw new Error('Classification failed');
    return await res.json();
  } catch (e) {
    console.error('Error classifying item:', e);
    return { error: e.message };
  }
};

export const classifyBrand = async (brand) => {
  try {
    const res = await fetch(`${API_URL}/classify/brand`, {
      method: 'POST',
      headers: withAuthHeaders(getStoredToken()),
      body: JSON.stringify(withDivision({ brand })),
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      return { error: parseApiError(payload, 'Brand classification failed') };
    }
    return payload;
  } catch (e) {
    console.error('Error classifying brand:', e);
    return { error: e.message || 'Brand classification failed' };
  }
};

export const classifySubsidiary = async (subsidiary) => {
  try {
    const res = await fetch(`${API_URL}/classify/subsidiary`, {
      method: 'POST',
      headers: withAuthHeaders(getStoredToken()),
      body: JSON.stringify(withDivision({ subsidiary })),
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      return { error: parseApiError(payload, 'Subsidiary classification failed') };
    }
    return payload;
  } catch (e) {
    console.error('Error classifying subsidiary:', e);
    return { error: e.message || 'Subsidiary classification failed' };
  }
};

export const classifyUploadInventory = async (fileName, records, fileDetails = {}) => {
  const res = await fetch(`${API_URL}/classify/upload`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...withAuthHeaders(getStoredToken()),
    },
    body: JSON.stringify(withDivision({
      file_name: fileName,
      records,
      file_details: fileDetails,
    })),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Upload classification failed'));
  }
  return res.json();
}

export const fetchClassificationUploads = async (limit = 20) => {
  const url = new URL(`${API_URL}/classify/uploads`);
  url.searchParams.set('limit', String(limit));
  const res = await fetch(url.toString(), {
    headers: {
      ...withAuthHeaders(getStoredToken()),
    },
  });

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to fetch classification uploads'));
  }
  return res.json();
}

export const fetchClassificationUploadDetail = async (batchId) => {
  const res = await fetch(`${API_URL}/classify/uploads/${batchId}`, {
    headers: {
      ...withAuthHeaders(getStoredToken()),
    },
  });

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to fetch classification upload detail'));
  }
  return res.json();
}

export const processAgentUpload = async (agentName, fileName, records, fileDetails = {}) => {
  const res = await fetch(`${API_URL}/agent-uploads/${encodeURIComponent(agentName)}`, {
    method: 'POST',
    headers: withAuthHeaders(getStoredToken()),
    body: JSON.stringify(withDivision({
      file_name: fileName,
      records,
      file_details: fileDetails,
    })),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Agent upload processing failed'));
  }
  return res.json();
}

export const fetchAgentUploads = async (agentName, limit = 20) => {
  const url = new URL(`${API_URL}/agent-uploads/${encodeURIComponent(agentName)}`);
  url.searchParams.set('limit', String(limit));
  const res = await fetch(url.toString(), {
    headers: withAuthHeaders(getStoredToken()),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to fetch agent uploads'));
  }
  return res.json();
}

export const fetchAgentUploadDetail = async (agentName, batchId) => {
  const res = await fetch(`${API_URL}/agent-uploads/${encodeURIComponent(agentName)}/${batchId}`, {
    headers: withAuthHeaders(getStoredToken()),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to fetch agent upload detail'));
  }
  return res.json();
}

export const classifyDivision = async (division) => classifySubsidiary(division);

export const generateStrategy = async (classification) => {
  try {
    const res = await fetch(`${API_URL}/strategy`, {
      method: 'POST',
      headers: withAuthHeaders(getStoredToken()),
      body: JSON.stringify(withDivision({ classification })),
    });
    if (!res.ok) throw new Error('Strategy generation failed');
    return await res.json();
  } catch (e) {
    console.error('Error generating strategy:', e);
    return { error: e.message };
  }
};

export const reviewStrategyPricing = async (classification, strategy, pricingReview) => {
  try {
    const res = await fetch(`${API_URL}/strategy/review-pricing`, {
      method: 'POST',
      headers: withAuthHeaders(getStoredToken()),
      body: JSON.stringify(withDivision({
        classification,
        strategy,
        pricing_review: pricingReview || {},
      })),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error(parseApiError(body, 'Pricing review failed'));
    }
    return await res.json();
  } catch (e) {
    console.error('Error reviewing strategy pricing:', e);
    return { error: e.message };
  }
};

export const executeStrategy = async (classification, strategy) => {
  try {
    const res = await fetch(`${API_URL}/execute`, {
      method: 'POST',
      headers: withAuthHeaders(getStoredToken()),
      body: JSON.stringify(withDivision({ classification, strategy })),
    });
    if (!res.ok) throw new Error('Execution plan generation failed');
    return await res.json();
  } catch (e) {
    console.error('Error generating execution plan:', e);
    return { error: e.message };
  }
};

export const generateResponsibilities = async (sku) => {
  try {
    const res = await fetch(`${API_URL}/responsibilities`, {
      method: 'POST',
      headers: withAuthHeaders(getStoredToken()),
      body: JSON.stringify(withDivision({ sku })),
    });
    if (!res.ok) throw new Error('Responsibilities generation failed');
    return await res.json();
  } catch (e) {
    console.error('Error generating responsibilities bundle:', e);
    return { error: e.message };
  }
};

export const generateMarketplaceRecommendation = async (sku) => {
  try {
    const res = await fetch(`${API_URL}/marketplace-recommendation`, {
      method: 'POST',
      headers: withAuthHeaders(getStoredToken()),
      body: JSON.stringify(withDivision({ sku })),
    });
    if (!res.ok) throw new Error('Marketplace recommendation generation failed');
    return await res.json();
  } catch (e) {
    console.error('Error generating marketplace recommendation:', e);
    return { error: e.message };
  }
};

export const generatePricingRecommendation = async (classification) => {
  try {
    const res = await fetch(`${API_URL}/pricing-recommendation`, {
      method: 'POST',
      headers: withAuthHeaders(getStoredToken()),
      body: JSON.stringify(withDivision({ classification })),
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok) return { error: parseApiError(payload, 'Pricing recommendation generation failed') };
    return payload;
  } catch (e) {
    console.error('Error generating pricing recommendation:', e);
    return { error: e.message || 'Pricing recommendation generation failed' };
  }
};

export const fetchNotifications = async () => {
  try {
    const res = await fetch(`${API_URL}/notifications`, {
      headers: withAuthHeaders(getStoredToken()),
    });
    if (!res.ok) throw new Error('Failed to fetch notifications');
    return await res.json();
  } catch (e) {
    console.error('Error fetching notifications:', e);
    return [];
  }
};

export const askAssistant = async (messages) => {
  try {
    const res = await fetch(`${API_URL}/chat`, {
      method: 'POST',
      headers: withAuthHeaders(getStoredToken()),
      body: JSON.stringify(withDivision({ messages })),
    });

    const contentType = res.headers.get('content-type') || '';
    const body = contentType.includes('application/json') ? await res.json() : { detail: await res.text() };

    if (!res.ok) {
      throw new Error(body?.detail || 'Chat request failed');
    }

    return body;
  } catch (e) {
    console.error('Error chatting with assistant:', e);
    return { error: e.message || 'Failed to reach assistant' };
  }
};

export const fetchUsers = async () => {
  const res = await fetch(`${API_URL}/users`, {
    headers: withAuthHeaders(getStoredToken()),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to load users'));
  }
  return res.json();
};

export const createUser = async (payload) => {
  const res = await fetch(`${API_URL}/users`, {
    method: 'POST',
    headers: withAuthHeaders(getStoredToken()),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to create user'));
  }
  return res.json();
};

export const updateUser = async (userId, payload) => {
  const res = await fetch(`${API_URL}/users/${userId}`, {
    method: 'PUT',
    headers: withAuthHeaders(getStoredToken()),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to update user'));
  }
  return res.json();
};

export const deleteUser = async (userId) => {
  const res = await fetch(`${API_URL}/users/${userId}`, {
    method: 'DELETE',
    headers: withAuthHeaders(getStoredToken()),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to delete user'));
  }
  return res.json();
};

export const fetchAdminOverview = async () => {
  const res = await fetch(`${API_URL}/admin/overview`, {
    headers: withAuthHeaders(getStoredToken()),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to load admin overview'));
  }
  return res.json();
};

export const fetchAdminSettings = async () => {
  const res = await fetch(`${API_URL}/admin/settings`, {
    headers: withAuthHeaders(getStoredToken()),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to load system settings'));
  }
  return res.json();
};

export const updateAdminSetting = async (key, value) => {
  const res = await fetch(`${API_URL}/admin/settings`, {
    method: 'PUT',
    headers: withAuthHeaders(getStoredToken()),
    body: JSON.stringify({ key, value }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to update setting'));
  }
  return res.json();
};

export const fetchAdminActivityLogs = async (limit = 100) => {
  const res = await fetch(`${API_URL}/admin/activity-logs?limit=${encodeURIComponent(limit)}`, {
    headers: withAuthHeaders(getStoredToken()),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to load activity logs'));
  }
  return res.json();
};

// ─── Shared multi-division agent hub ────────────────────────────────────────

const buildQuery = (params = {}) => {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  });
  const query = search.toString();
  return query ? `?${query}` : '';
};

export const fetchDivisions = async () => {
  const res = await fetch(`${API_URL}/divisions`, { headers: withAuthHeaders(getStoredToken()) });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to load divisions'));
  }
  return res.json();
};

export const fetchAgentReportFilterOptions = async () => {
  const res = await fetch(`${API_URL}/agent-reports/filter-options`, { headers: withAuthHeaders(getStoredToken()) });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to load report filters'));
  }
  return res.json();
};

export const fetchAgentReports = async (filters = {}) => {
  const res = await fetch(`${API_URL}/agent-reports${buildQuery(filters)}`, {
    headers: withAuthHeaders(getStoredToken()),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to load system reports'));
  }
  return res.json();
};

export const fetchAgentReport = async (reportId) => {
  const res = await fetch(`${API_URL}/agent-reports/${reportId}`, {
    headers: withAuthHeaders(getStoredToken()),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to load report'));
  }
  return res.json();
};

export const createAgentReport = async (payload) => {
  const res = await fetch(`${API_URL}/agent-reports`, {
    method: 'POST',
    headers: withAuthHeaders(getStoredToken()),
    body: JSON.stringify(withDivision(payload)),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to save report'));
  }
  return res.json();
};

export const deleteAgentReport = async (reportId) => {
  const res = await fetch(`${API_URL}/agent-reports/${reportId}`, {
    method: 'DELETE',
    headers: withAuthHeaders(getStoredToken()),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to delete report'));
  }
  return res.json();
};

export const fetchAgentActivity = async (filters = {}) => {
  const res = await fetch(`${API_URL}/agent-activity${buildQuery(filters)}`, {
    headers: withAuthHeaders(getStoredToken()),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(parseApiError(body, 'Failed to load agent history'));
  }
  return res.json();
};
