export interface Finding {
  code: string;
  id: string;
  message: string;
  severity: 'error' | 'info';
}

export interface Order {
  id: string;
  expected: number;
  captures: number;
  status?: string;
  expectedStatus?: string;
  receipts?: number;
  refunds?: number;
  expectedRefunds?: number;
  fulfillments?: number;
  expectedFulfillments?: number;
  attempts?: number;
  maxAttempts?: number;
  authorizations?: number;
  expectedAuthorizations?: number;
  expectedMinor?: number;
  capturedMinor?: number;
}
