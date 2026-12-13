import { User, Farm, Worker, AttendanceMatrix, AttendanceRecord, Payment, AuditLog, PaymentType } from '../types';
import type { NotificationInbox, AiChatReply } from '../types';

const getApiBase = (): string => {
  if (process.env.NODE_ENV === 'development') {
    return (process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:5000/api').replace(/\/+$/, '');
  }
  return '/api';
};

export const TOKEN_KEY = 'chandragiri_token';
export const USER_KEY = 'chandragiri_user';
export const REQUEST_TIMEOUT_MS = 60_000;
const failedEndpoints = new Set<string>();

function reportAvailability(endpoint: string, available: boolean) {
  if (typeof window === 'undefined') return;
  if (available) failedEndpoints.delete(endpoint);
  else failedEndpoints.add(endpoint);
  window.dispatchEvent(new Event(failedEndpoints.size ? 'chandragiri:api-offline' : 'chandragiri:api-online'));
}

export function getToken(): string {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY) || '';
}

export function setToken(token: string, persist = true): void {
  if (typeof window === 'undefined') return;
  if (persist) {
    localStorage.setItem(TOKEN_KEY, token);
    sessionStorage.removeItem(TOKEN_KEY);
  } else {
    sessionStorage.setItem(TOKEN_KEY, token);
    localStorage.removeItem(TOKEN_KEY);
  }
}

export function clearToken(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  sessionStorage.removeItem(USER_KEY);
}

export async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const base = getApiBase();
  const url = `${base}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
  const token = getToken();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> || {}),
  };

  if (token && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const controller = new AbortController();
  let timedOut = false;
  const deadline = setTimeout(() => { timedOut = true; controller.abort(); }, REQUEST_TIMEOUT_MS);
  const cancel = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) cancel();
  else options.signal?.addEventListener('abort', cancel, { once: true });
  let res: Response;
  let data;
  try {
    res = await fetch(url, { ...options, headers, cache: 'no-store', signal: controller.signal });
    data = await res.json().catch((error) => { if (controller.signal.aborted) throw error; return null; });
    if (controller.signal.aborted) throw controller.signal.reason;
  } catch (error) {
    if (options.signal?.aborted && !timedOut) throw error;
    reportAvailability(endpoint, false);
    if (timedOut) {
      const writesData = !['GET', 'HEAD'].includes((options.method || 'GET').toUpperCase());
      throw new Error(writesData ? 'The request timed out. Reload to check whether your change was saved before trying again.' : 'The server took too long to respond. Please try again.', { cause: error });
    }
    throw new Error('Cannot reach the estate server. Check your connection and try again.', { cause: error });
  } finally {
    clearTimeout(deadline);
    options.signal?.removeEventListener('abort', cancel);
  }
  reportAvailability(endpoint, res.status < 500);

  if (!res.ok) {
    if (((res.status === 401 && endpoint !== '/auth/login') || data?.code === 'ACCOUNT_EXPIRED') && getToken() === token) {
      clearToken();
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('chandragiri:session-expired'));
    }
    const message = data?.error || data?.message || `Request failed with status ${res.status}`;
    const error = new Error(message);
    Object.assign(error, { status: res.status, code: data?.code });
    throw error;
  }

  if (data === null) throw new Error('The server returned an invalid API response');
  return data as T;
}

export const api = {
  async getDashboardSnapshot(): Promise<{ farms: Farm[]; workers: Worker[]; attendanceRecords: AttendanceRecord[] }> {
    return request('/snapshot?view=dashboard');
  },
  async getPaymentsSnapshot(): Promise<{ workers: Worker[]; payments: Payment[]; attendanceRecords: AttendanceRecord[] }> {
    return request('/snapshot?view=payments');
  },
  async getAttendanceSetup(): Promise<{ farms: Farm[]; workers: Worker[] }> {
    return request('/snapshot?view=attendance');
  },
  // Auth
  async login(username: string, password: string): Promise<{ token: string; user: User }> {
    return request<{ token: string; user: User }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  },

  async getProfile(): Promise<{ user: User }> {
    return request<{ user: User }>('/auth/profile');
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<{ success: boolean; token: string }> {
    return request('/auth/password', {
      method: 'POST',
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    });
  },

  async logout(): Promise<void> {
    try {
      await request('/auth/logout', { method: 'POST' });
    } catch (error) {
      if (!(error instanceof Error && 'status' in error && error.status === 401)) throw error;
    }
    clearToken();
  },

  async getNotificationInbox(before?: string): Promise<NotificationInbox> {
    return request(`/notifications${before ? `?before=${encodeURIComponent(before)}` : ''}`);
  },
  async markNotificationsRead(ids: string[]): Promise<{ success: boolean }> {
    return request('/notifications/read', { method: 'POST', body: JSON.stringify({ ids }) });
  },

  // Farms
  async getFarms(includeArchived = false): Promise<{ farms: Farm[] }> {
    return request<{ farms: Farm[] }>(`/farms${includeArchived ? '?include_archived=true' : ''}`);
  },

  async createFarm(data: { name: string; location?: string | null }): Promise<{ success: boolean; farm: Farm }> {
    return request<{ success: boolean; farm: Farm }>('/farms', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async updateFarm(id: string, data: { name?: string; location?: string | null; archived?: boolean }): Promise<{ success: boolean; farm: Farm }> {
    return request<{ success: boolean; farm: Farm }>(`/farms/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  async deleteFarm(id: string): Promise<{ success: boolean }> {
    return request<{ success: boolean }>(`/farms/${id}`, {
      method: 'DELETE',
    });
  },

  // Workers
  async getWorkers(includeArchived = false): Promise<{ workers: Worker[] }> {
    return request<{ workers: Worker[] }>(`/workers${includeArchived ? '?include_archived=true' : ''}`);
  },

  async createWorker(data: Partial<Worker>): Promise<{ success: boolean; worker: Worker }> {
    return request<{ success: boolean; worker: Worker }>('/workers', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async updateWorker(id: string, data: Partial<Worker>): Promise<{ success: boolean; worker: Worker }> {
    return request<{ success: boolean; worker: Worker }>(`/workers/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  async deleteWorker(id: string): Promise<{ success: boolean }> {
    return request<{ success: boolean }>(`/workers/${id}`, {
      method: 'DELETE',
    });
  },

  // Attendance
  async getAttendance(params: { date?: string; farm_id?: string; month?: string } = {}): Promise<{
    attendance: AttendanceMatrix;
    records?: AttendanceRecord[];
    versions?: Record<string, string | null>;
  }> {
    const query = new URLSearchParams();
    if (params.date) query.set('date', params.date);
    if (params.farm_id) query.set('farm_id', params.farm_id);
    if (params.month) query.set('month', params.month);
    const qs = query.toString();
    return request<{ attendance: AttendanceMatrix; records?: AttendanceRecord[]; versions?: Record<string,string|null> }>(`/attendance${qs ? `?${qs}` : ''}`);
  },

  async recordAttendance(data: {
    date: string;
    farm_id: string;
    records: Record<string, string>;
    expected: Record<string, string | null>;
  }): Promise<{ success: boolean; count: number; versions: Record<string,string|null> }> {
    return request<{ success: boolean; count: number; versions: Record<string,string|null> }>('/attendance', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async deleteAttendance(params: { date: string; farm_id?: string }): Promise<{ success: boolean; count: number }> {
    const query = new URLSearchParams();
    if (params.date) query.set('date', params.date);
    if (params.farm_id) query.set('farm_id', params.farm_id);
    const qs = query.toString();
    return request<{ success: boolean; count: number }>(`/attendance${qs ? `?${qs}` : ''}`, {
      method: 'DELETE',
    });
  },

  // Payments
  async getPayments(params: { worker_id?: string; start_date?: string; end_date?: string } = {}): Promise<{
    payments: Payment[];
  }> {
    const query = new URLSearchParams();
    if (params.worker_id) query.set('worker_id', params.worker_id);
    if (params.start_date) query.set('start_date', params.start_date);
    if (params.end_date) query.set('end_date', params.end_date);
    const qs = query.toString();
    return request<{ payments: Payment[] }>(`/payments${qs ? `?${qs}` : ''}`);
  },

  async recordPayment(data: {
    worker_id: string;
    amount: number;
    request_id?: string;
    type?: PaymentType;
    date: string;
    notes?: string;
  }): Promise<{ success: boolean; payment: Payment }> {
    return request<{ success: boolean; payment: Payment }>('/payments', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async clearAllPayments(): Promise<{ success: boolean; count: number }> {
    return request<{ success: boolean; count: number }>('/payments/all', {
      method: 'DELETE',
    });
  },

  async deletePaymentsRange(startDate: string, endDate: string): Promise<{ success: boolean; count: number }> {
    const query = new URLSearchParams({ start_date: startDate, end_date: endDate });
    return request<{ success: boolean; count: number }>(`/payments?${query.toString()}`, {
      method: 'DELETE',
    });
  },

  // Admin: Users & Audit Logs
  async getUsers(): Promise<{ users: User[] }> {
    return request<{ users: User[] }>('/users');
  },

  async createUser(data: { username: string; password: string; role?: User['role']; account_type?: User['account_type']; duration_val?: string; duration_unit?: string; permissions?: User['permissions'] }): Promise<{ success: boolean; user: User }> {
    return request<{ success: boolean; user: User }>('/users', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async updateUser(id: string, data: { username?: string; password?: string; permissions?: User['permissions'] }): Promise<{ success: boolean; signInAgain: boolean }> {
    return request('/users/' + id, { method: 'PUT', body: JSON.stringify(data) });
  },
  async deleteUser(id: string): Promise<{ success: boolean }> {
    return request<{ success: boolean }>(`/users/${id}`, {
      method: 'DELETE',
    });
  },

  async getLogs(params: {
    username?: string;
    action_type?: string;
    start_date?: string;
    end_date?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<{
    logs: AuditLog[];
    total: number;
    filters?: { actionTypes: string[]; users: string[] };
  }> {
    const query = new URLSearchParams();
    if (params.username) query.set('username', params.username);
    if (params.action_type) query.set('action_type', params.action_type);
    if (params.start_date) query.set('start_date', params.start_date);
    if (params.end_date) query.set('end_date', params.end_date);
    if (params.limit) query.set('limit', String(params.limit));
    if (params.offset) query.set('offset', String(params.offset));
    const qs = query.toString();
    return request<{ logs: AuditLog[]; total: number; filters?: { actionTypes: string[]; users: string[] } }>(`/logs${qs ? `?${qs}` : ''}`);
  },

  // AI Assistant
  async getAiStatus(): Promise<{ available: boolean; attendanceAvailable: boolean; lookupsAvailable?: boolean }> {
    return request('/ai/status');
  },
  async getChats(): Promise<{ conversations: { id: string; title: string; updated_at: number; turn_count: number }[] }> { return request('/ai/chats'); },
  async getChat(id: string): Promise<{ id: string; title: string; messages: { id: string; role: 'user' | 'assistant'; content: string }[] }> { return request(`/ai/chats/${encodeURIComponent(id)}`); },
  async previewAiAttendance(data: { date: string; farm_id: string; records: Record<string, string>; expected: Record<string, string | null>; conversationId?: string; requestId?: string }): Promise<AiChatReply> {
    return request('/ai/attendance/preview', { method: 'POST', body: JSON.stringify(data) });
  },
  async chatWithAi(data: { prompt: string; pendingToken?: string; conversationId?: string; requestId?: string }): Promise<AiChatReply> {
    return request('/ai', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
};
