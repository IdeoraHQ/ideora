import type { UserProfile } from '@/types';

export interface ProfileCompletenessCheckItem {
  key: 'bio' | 'skills' | 'preferred_roles' | 'interests';
  label: string;
  done: boolean;
}

export interface DetailedProfileCompleteness {
  percentage: number;
  completedCount: number;
  totalCount: number;
  isComplete: boolean;
  items: ProfileCompletenessCheckItem[];
}

export function assessProfileCompleteness(
  profile: Partial<UserProfile> | null | undefined
): DetailedProfileCompleteness {
  const hasBio = Boolean(profile?.bio && profile.bio.trim().length >= 20);
  const hasSkills = Boolean(
    profile?.skills && profile.skills.some((s) => s.trim().length > 0)
  );
  const hasPreferredRoles = Boolean(
    profile?.preferred_roles &&
      profile.preferred_roles.some((r) => r.trim().length > 0)
  );
  const hasInterestsOrPitch = Boolean(
    (profile?.interests && profile.interests.some((i) => i.trim().length > 0)) ||
      (profile?.looking_to_contribute &&
        profile.looking_to_contribute.trim().length >= 10)
  );

  const items: ProfileCompletenessCheckItem[] = [
    { key: 'bio', label: 'Bio (20+ chars)', done: hasBio },
    { key: 'skills', label: 'Skills', done: hasSkills },
    { key: 'preferred_roles', label: 'Preferred Roles', done: hasPreferredRoles },
    { key: 'interests', label: 'Interests or Goals', done: hasInterestsOrPitch },
  ];

  const completedCount = items.filter((item) => item.done).length;
  const totalCount = items.length;
  const percentage = Math.round((completedCount / totalCount) * 100);

  return {
    percentage,
    completedCount,
    totalCount,
    isComplete: completedCount === totalCount,
    items,
  };
}
