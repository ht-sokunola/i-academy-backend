import { Role } from '../../generated/prisma/enums';

/**
 * The permissions the portal's screens are gated by. The list, its grouping and the defaults
 * mirror the frontend's `lib/permissions.ts`; a role's saved set overrides its default.
 */
export const PERMISSIONS = [
  'view_own_progress',
  'download_certificates',
  'enroll_programs',
  'view_cohorts',
  'manage_students',
  'grade_assignments',
  'view_progress',
  'manage_applications',
  'manage_cohorts',
  'view_analytics',
  'manage_users',
  'full_access',
  'system_settings',
  'financial_reports',
  'user_management',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const DEFAULT_ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  [Role.STUDENT]: ['view_own_progress', 'download_certificates', 'enroll_programs'],
  [Role.TUTOR]: ['view_cohorts', 'manage_students', 'grade_assignments', 'view_progress'],
  [Role.TRAINER]: ['view_cohorts', 'manage_students', 'grade_assignments', 'view_progress'],
  [Role.ADMIN]: [
    'manage_applications',
    'manage_cohorts',
    'view_analytics',
    'manage_users',
    'view_cohorts',
    'view_progress',
  ],
  [Role.SUPER_ADMIN]: [
    'full_access',
    'system_settings',
    'user_management',
    'financial_reports',
    'manage_applications',
    'manage_cohorts',
    'view_analytics',
    'manage_users',
    'view_cohorts',
    'view_progress',
  ],
};

export interface PermissionCategory {
  name: string;
  permissions: { key: Permission; label: string; description: string }[];
}

export const PERMISSION_CATEGORIES: PermissionCategory[] = [
  {
    name: 'Academic',
    permissions: [
      {
        key: 'view_own_progress',
        label: 'View Own Progress',
        description: 'View personal learning progress and achievements',
      },
      {
        key: 'grade_assignments',
        label: 'Grade Assignments',
        description: 'Grade student assignments and assessments',
      },
      {
        key: 'view_progress',
        label: 'View Student Progress',
        description: 'View progress of all students across cohorts',
      },
    ],
  },
  {
    name: 'Content & Programs',
    permissions: [
      {
        key: 'download_certificates',
        label: 'Download Certificates',
        description: 'Download completion certificates',
      },
      {
        key: 'enroll_programs',
        label: 'Enroll in Programs',
        description: 'Enroll in available learning programs',
      },
    ],
  },
  {
    name: 'User Management',
    permissions: [
      {
        key: 'manage_users',
        label: 'Manage Users',
        description: 'Create, edit, and deactivate user accounts',
      },
      {
        key: 'user_management',
        label: 'User Administration',
        description: 'Full user administration capabilities',
      },
      {
        key: 'manage_students',
        label: 'Manage Students',
        description: 'Manage student records and enrollments',
      },
    ],
  },
  {
    name: 'Administration',
    permissions: [
      {
        key: 'manage_applications',
        label: 'Manage Applications',
        description: 'Review and process student applications',
      },
      {
        key: 'manage_cohorts',
        label: 'Manage Cohorts',
        description: 'Create and manage learning cohorts',
      },
      {
        key: 'view_cohorts',
        label: 'View Cohorts',
        description: 'View cohort information and details',
      },
      {
        key: 'view_analytics',
        label: 'View Analytics',
        description: 'Access analytics and reporting dashboards',
      },
    ],
  },
  {
    name: 'System',
    permissions: [
      {
        key: 'full_access',
        label: 'Full Access',
        description: 'Unrestricted access to all features (Super Admin only)',
      },
      {
        key: 'system_settings',
        label: 'System Settings',
        description: 'Modify system-wide configuration and settings',
      },
      {
        key: 'financial_reports',
        label: 'Financial Reports',
        description: 'Access financial reports and data',
      },
    ],
  },
];
