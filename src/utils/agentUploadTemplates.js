const MANDATORY_COLUMNS = [
  'sku_code',
  'display_name',
  'subsidiary',
  'agency_brand',
  'sum_on_hand',
  'avg_cost',
];

const AGENT_SPECIFIC_REQUIRED = {};

const TEMPLATE_CONFIG = {
  classification: {
    fileName: 'classification-upload-template.csv',
    headers: [
      'sku_code',
      'display_name',
      'subsidiary',
      'agency_brand',
      'sum_on_hand',
      'avg_cost',
    ],
    sampleRows: [
      {
        sku_code: 'SKU-1001',
        display_name: 'Industrial Bearing 6205',
        subsidiary: 'S01',
        agency_brand: 'NSK',
        sum_on_hand: 120,
        avg_cost: 35.5,
      },
    ],
  },
  strategy: {
    fileName: 'strategy-upload-template.csv',
    headers: [
      'sku_code',
      'display_name',
      'subsidiary',
      'agency_brand',
      'sum_on_hand',
      'avg_cost',
      'total_cost',
      'status',
      'product_category',
      'product_segment',
      'margin_pct',
      'demand',
      'competitor_demand',
      'customer_history',
      'warehouse_location',
      'age_days',
    ],
    sampleRows: [
      {
        sku_code: 'SKU-2007',
        display_name: 'Legacy Servo Motor',
        subsidiary: 'S24',
        agency_brand: 'Siemens',
        sum_on_hand: 38,
        avg_cost: 980,
        total_cost: 37240,
        status: 'Slow-Moving',
        product_category: 'Automation',
        product_segment: 'Motors',
        margin_pct: 14.5,
        demand: 'Low',
        competitor_demand: 'Rising',
        customer_history: 'repeat_buyers',
        warehouse_location: 'Main Warehouse B',
        age_days: 460,
      },
    ],
  },
  execution: {
    fileName: 'execution-upload-template.csv',
    headers: [
      'sku_code',
      'display_name',
      'subsidiary',
      'agency_brand',
      'sum_on_hand',
      'avg_cost',
      'total_cost',
      'status',
      'product_category',
      'product_segment',
      'margin_pct',
      'demand',
      'warehouse_location',
      'age_days',
      'customer_history',
    ],
    sampleRows: [
      {
        sku_code: 'SKU-3050',
        display_name: 'Hydraulic Pump Series X',
        subsidiary: 'S12',
        agency_brand: 'Parker',
        sum_on_hand: 22,
        avg_cost: 1200,
        total_cost: 26400,
        status: 'Slow-Moving',
        product_category: 'Hydraulics',
        product_segment: 'Pumps',
        margin_pct: 18,
        demand: 'Medium',
        warehouse_location: 'Warehouse C',
        age_days: 330,
        customer_history: 'direct_buyers',
      },
    ],
  },
  assistant: {
    fileName: 'assistant-upload-template.csv',
    headers: [
      'sku_code',
      'display_name',
      'subsidiary',
      'agency_brand',
      'sum_on_hand',
      'avg_cost',
      'total_cost',
      'query',
      'notes',
    ],
    sampleRows: [
      {
        sku_code: 'SKU-4102',
        display_name: 'Control Valve 3-inch',
        subsidiary: 'S25',
        agency_brand: 'Emerson',
        sum_on_hand: 14,
        avg_cost: 430,
        total_cost: 6020,
        query: 'Recommend the best disposal channel and next action for this item.',
        notes: 'Customer order delays in last quarter',
      },
    ],
  },
  pricing: {
    fileName: 'pricing-recommendation-upload-template.csv',
    headers: ['sku_code', 'display_name', 'subsidiary', 'agency_brand', 'sum_on_hand', 'avg_cost', 'total_cost', 'age_days', 'product_category', 'condition'],
    sampleRows: [{ sku_code: 'SKU-5100', display_name: 'Industrial Bearing', subsidiary: 'S01', agency_brand: 'NSK', sum_on_hand: 40, avg_cost: 125, total_cost: 5000, age_days: 420, product_category: 'Bearings', condition: 'Good' }],
  },
  marketplace: {
    fileName: 'marketplace-recommendation-upload-template.csv',
    headers: ['sku_code', 'display_name', 'subsidiary', 'agency_brand', 'sum_on_hand', 'avg_cost', 'total_cost', 'product_category', 'product_segment', 'country'],
    sampleRows: [{ sku_code: 'SKU-6200', display_name: 'Hydraulic Pump', subsidiary: 'S12', agency_brand: 'Parker', sum_on_hand: 22, avg_cost: 1200, total_cost: 26400, product_category: 'Hydraulics', product_segment: 'Pumps', country: 'UAE' }],
  },
};

const canonicalKey = (value) => String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');

const csvEscape = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;

const collectPresentHeaders = (records) => {
  const headers = new Set();
  for (const row of records) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      continue;
    }
    for (const key of Object.keys(row)) {
      headers.add(canonicalKey(key));
    }
  }
  return headers;
};

const findMissingColumns = (headers, requiredColumns) => {
  return requiredColumns.filter((col) => !headers.has(canonicalKey(col)));
};

export const downloadAgentTemplateCsv = (agentType) => {
  const config = TEMPLATE_CONFIG[agentType];
  if (!config) {
    throw new Error(`No upload template registered for agent '${agentType}'.`);
  }

  const csvRows = [
    config.headers,
    ...config.sampleRows.map((row) => config.headers.map((header) => row?.[header] ?? '')),
  ];

  const content = csvRows.map((line) => line.map(csvEscape).join(',')).join('\n');
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = config.fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

export const validateAgentUploadRecords = (records, agentType) => {
  if (!Array.isArray(records) || records.length === 0) {
    return { ok: false, message: 'No rows found in uploaded file.' };
  }

  const invalidRows = records
    .map((row, index) => ({ row, rowNumber: index + 1 }))
    .filter(({ row }) => !row || typeof row !== 'object' || Array.isArray(row))
    .map(({ rowNumber }) => rowNumber);

  if (invalidRows.length > 0) {
    const preview = invalidRows.slice(0, 10).join(', ');
    const suffix = invalidRows.length > 10 ? ', ...' : '';
    return {
      ok: false,
      message: `Invalid file format. Rows must be object-like records. Invalid rows: ${preview}${suffix}.`,
    };
  }

  const headers = collectPresentHeaders(records);
  const missingMandatory = findMissingColumns(headers, MANDATORY_COLUMNS);
  if (missingMandatory.length > 0) {
    return {
      ok: false,
      message: `Missing mandatory column(s): ${missingMandatory.join(', ')}.`,
    };
  }

  const extraRequired = AGENT_SPECIFIC_REQUIRED[agentType] || [];
  const missingAgentSpecific = findMissingColumns(headers, extraRequired);
  if (missingAgentSpecific.length > 0) {
    return {
      ok: false,
      message: `Missing required ${agentType} column(s): ${missingAgentSpecific.join(', ')}.`,
    };
  }

  return { ok: true };
};

export const getAgentTemplateColumnsHint = () => {
  const baseHint = 'Mandatory: sku_code, display_name, subsidiary, agency_brand, sum_on_hand, avg_cost';
  return baseHint;
};
