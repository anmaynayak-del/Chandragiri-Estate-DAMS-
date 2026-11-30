export type UserRole = 'admin' | 'user';
export interface AiAttendancePreview {
  date: string;
  farmId: string;
  farmName: string;
  entries: { workerId: string; workerName: string; before: string | null; after: string | null }[];
}
export interface AiChatReply {
  reply: string;
  pendingToken?: string;
  mode?: 'confirm' | 'edit';
  changed?: boolean;
  attendancePreview?: AiAttendancePreview;
}
export interface InboxNotification {
  id: string;
  title: string;
  message: string;
  url: string;
  created_at: number;
  read_at: number | null;
}
export interface NotificationInbox {
  notifications: InboxNotification[];
  unread: number;
  next_cursor: string | null;
}
export type AccountType = 'normal' | 'time_bound' | 'demo';

export interface UserPermissions {
  add_workers?: boolean;
  add_farms?: boolean;
  manage_workers?: boolean;
  record_attendance?: boolean;
  manage_farms?: boolean;
  view_reports?: boolean;
  manage_users?: boolean;
  farm_ids?: string[];
  [key: string]: boolean | string[] | undefined;
}

export interface User {
  id: string;
  username: string;
  role: UserRole;
  account_type: AccountType;
  expires_at?: number | null;
  permissions?: UserPermissions;
  language?: string;
  theme?: string;
  isExpired?: boolean;
  created_at?: number;
  updated_at?: number;
}

export interface Farm {
  archived_at?: number | null;
  id: string;
  name: string;
  location?: string | null;
  created_by?: string;
  created_at?: number;
  updated_at?: number;
}

export interface Worker {
  gender?: 'male' | 'female' | 'other' | 'prefer_not_to_say' | null;
  archived_at?: number | null;
  archived?: boolean;
  id: string;
  name: string;
  role: string;
  daily_wage: number;
  overtime_charge: number;
  employment_type?: 'daily' | 'hourly';
  hourly_rate?: number;
  wage_history?: string | null;
  effective_from?: string;
  expected_updated_at?: number;
  phone?: string | null;
  loan_amount: number;
  paid_amount: number;
  is_active: boolean;
  created_by?: string;
  created_at?: number;
  updated_at?: number;
}

export type AttendanceStatus = '1' | '0.5' | 'OT' | '0';

export interface AttendanceRecord {
  id: string;
  date: string;
  farm_id: string;
  worker_id: string;
  status: string;
  notes?: string | null;
  recorded_by?: string;
  created_at?: number;
  updated_at?: number;
}

export type AttendanceMatrix = Record<string, Record<string, Record<string, string>>>;

export type PaymentType = 'wage' | 'advance_loan' | 'settlement';

export interface Payment {
  id: string;
  worker_id: string;
  amount: number;
  type: PaymentType;
  date: string;
  notes?: string | null;
  recorded_by?: string;
  created_at: number;
  worker?: {
    id: string;
    name: string;
    role?: string;
  };
}

export interface AuditLog {
  id: string;
  user_id?: string | null;
  username: string;
  action_type: string;
  action_description: string;
  details?: unknown;
  ip_address?: string | null;
  user_agent?: string | null;
  created_at: number;
}

export interface DashboardStats {
  totalFarms: number;
  totalWorkers: number;
  todayAttendanceCount: number;
  totalPendingPayouts: number;
}
