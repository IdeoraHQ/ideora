import React, { useRef, useState } from 'react';
import { useNavigate, Link, useLocation } from 'react-router-dom';
import {
  Lightbulb,
  Plus,
  Trash2,
  Rocket,
  Save,
  ArrowLeft,
  ArrowRight,
  AlertCircle,
  Users,
  Tag,
  Sparkles,
  Lock,
  ShieldCheck,
  Compass,
  Check,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { createIdea, suggestIdeaRoles } from '@/services/api';
import { adminSetIdeaStarterFlag } from '@/services/api/admin';
import { SeoHead } from '@/components/seo/SeoHead';
import { CustomSelect } from '@/components/common';
import type { CollaborationType, IdeaStatus, SkillCategory } from '@/types';

interface RoleDraft {
  role_title: string;
  category: SkillCategory;
  spots_available: number;
  description: string;
}

const categories = [
  'Developer Tools',
  'Fintech',
  'HealthTech',
  'Creator Economy',
  'Climate & Sustainability',
  'Education',
  'AI & Automation',
  'Consumer Social',
];

const collaborationTypes: {
  label: string;
  value: CollaborationType;
  desc: string;
}[] = [
  {
    label: 'Co-Founder',
    value: 'co_founder',
    desc: 'Long-term partner sharing core ownership & product direction',
  },
  {
    label: 'Core Contributor',
    value: 'contributor',
    desc: 'Active builder contributing specific features or design',
  },
  {
    label: 'Open Source',
    value: 'open_source',
    desc: 'Community-driven open-source project welcoming PRs',
  },
  {
    label: 'Advisor / Mentor',
    value: 'advisor',
    desc: 'Domain expert providing strategic or technical guidance',
  },
];

const skillCategories: { label: string; value: SkillCategory }[] = [
  { label: 'Frontend', value: 'frontend' },
  { label: 'Backend', value: 'backend' },
  { label: 'Fullstack', value: 'fullstack' },
  { label: 'UI/UX Design', value: 'design' },
  { label: 'Product', value: 'product' },
  { label: 'AI / ML', value: 'ai' },
  { label: 'Marketing / Growth', value: 'marketing' },
];

interface ChatOriginState {
  fromConversation?: {
    conversationId?: string;
    partnerName?: string;
    partnerUsername?: string;
    existingIdeaTitle?: string;
    purpose?: string;
  };
}

export const CreateIdeaPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, profile } = useAuth();
  const fromConversation = (location.state as ChatOriginState | null)?.fromConversation;

  const [showChatOriginBanner, setShowChatOriginBanner] = useState(
    Boolean(fromConversation)
  );
  const [title, setTitle] = useState(() => {
    if (!fromConversation) return '';
    if (fromConversation.purpose) {
      return `${fromConversation.purpose}`.slice(0, 120);
    }
    if (fromConversation.existingIdeaTitle) {
      return `Spin-off: ${fromConversation.existingIdeaTitle}`.slice(0, 120);
    }
    return '';
  });
  const [summary, setSummary] = useState(() => {
    if (!fromConversation) return '';
    return `Concept sparked while collaborating with ${
      fromConversation.partnerName || 'a builder'
    } on Ideora.`;
  });
  const [description, setDescription] = useState('');
  const [isProtected, setIsProtected] = useState(true);
  const [acknowledgedPublicRisk, setAcknowledgedPublicRisk] = useState(false);
  const [protectedBlueprint, setProtectedBlueprint] = useState('');
  const [markAsStarter, setMarkAsStarter] = useState(false);
  const [category, setCategory] = useState(categories[0]);
  const [collaborationType, setCollaborationType] =
    useState<CollaborationType>('co_founder');
  const [tagInput, setTagInput] = useState('');
  const [tags, setTags] = useState<string[]>(['TypeScript', 'AI']);
  const [roles, setRoles] = useState<RoleDraft[]>([
    {
      role_title: 'Fullstack Engineer',
      category: 'fullstack',
      spots_available: 1,
      description: '',
    },
  ]);

  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [suggestingRoles, setSuggestingRoles] = useState(false);
  const [roleAiMessage, setRoleAiMessage] = useState<string | null>(null);
  const [currentStep, setCurrentStep] = useState<1 | 2 | 3>(1);
  const cardTopRef = useRef<HTMLDivElement | null>(null);

  const wizardSteps: { id: 1 | 2 | 3; label: string; shortDesc: string }[] = [
    { id: 1, label: 'The Basics', shortDesc: 'Title, pitch & tags' },
    { id: 2, label: 'Team & Roles', shortDesc: 'Structure & open seats' },
    { id: 3, label: 'Privacy & Story', shortDesc: 'Teaser lock & blueprint' },
  ];

  const scrollToFormTop = () => {
    cardTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const validateStep = (step: 1 | 2 | 3): string | null => {
    if (step === 1) {
      if (title.trim().length < 5) {
        return 'Idea title must be at least 5 characters long.';
      }
      if (summary.trim().length < 15) {
        return 'Please provide a clear elevator summary (at least 15 characters).';
      }
    }
    if (step === 3) {
      if (description.trim().length < 30) {
        return 'Please provide a detailed description of the problem and vision (at least 30 characters).';
      }
      if (isProtected && protectedBlueprint.trim().length < 20) {
        return 'Please provide a Protected Full Blueprint (at least 20 characters) to unlock for approved collaborators.';
      }
      if (!isProtected && !acknowledgedPublicRisk) {
        return 'Please acknowledge the public visibility warning before publishing without Protected Teaser Mode.';
      }
    }
    return null;
  };

  const handleNextStep = () => {
    setError(null);
    const stepErr = validateStep(currentStep);
    if (stepErr) {
      setError(stepErr);
      scrollToFormTop();
      return;
    }
    if (currentStep < 3) {
      setCurrentStep((prev) => (prev + 1) as 1 | 2 | 3);
      scrollToFormTop();
    }
  };

  const handlePrevStep = () => {
    setError(null);
    if (currentStep > 1) {
      setCurrentStep((prev) => (prev - 1) as 1 | 2 | 3);
      scrollToFormTop();
    }
  };

  const handleJumpToStep = (target: 1 | 2 | 3) => {
    setError(null);
    if (target <= currentStep) {
      setCurrentStep(target);
      scrollToFormTop();
      return;
    }
    // Validate intermediate steps before jumping ahead
    for (let s = currentStep; s < target; s++) {
      const stepErr = validateStep(s as 1 | 2 | 3);
      if (stepErr) {
        setError(stepErr);
        scrollToFormTop();
        return;
      }
    }
    setCurrentStep(target);
    scrollToFormTop();
  };

  const handleSuggestRoles = async () => {
    setRoleAiMessage(null);
    if (!title.trim() && !summary.trim() && !description.trim()) {
      setRoleAiMessage(
        'Enter an idea title or summary above first so ORA can suggest tailored roles.'
      );
      return;
    }

    setSuggestingRoles(true);
    const { data, error: aiErr } = await suggestIdeaRoles({
      title: title.trim(),
      summary: summary.trim(),
      description: description.trim(),
      category,
      collaborationType,
    });
    setSuggestingRoles(false);

    if (aiErr || !data || data.length === 0) {
      setRoleAiMessage(
        aiErr?.message || 'Unable to generate role suggestions right now.'
      );
      return;
    }

    setRoles((prev) => {
      const isOnlyDefaultRow =
        prev.length === 1 &&
        prev[0].role_title === 'Fullstack Engineer' &&
        !prev[0].description.trim();

      if (isOnlyDefaultRow) {
        return data;
      }

      const existingTitles = new Set(
        prev.map((r) => r.role_title.trim().toLowerCase())
      );
      const uniqueNew = data.filter(
        (r) => !existingTitles.has(r.role_title.trim().toLowerCase())
      );
      return uniqueNew.length > 0 ? [...prev, ...uniqueNew] : data;
    });
    setRoleAiMessage(`Added ${data.length} role suggestions from ORA — review or edit below.`);
  };

  if (!isAuthenticated) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-20 text-center">
        <div className="rounded-2xl border border-surface-border bg-surface-white p-10 shadow-sm">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-ice text-brand-royal mb-4">
            <Lightbulb className="h-6 w-6" />
          </div>
          <h1 className="text-3xl font-light text-typography-navy">
            Sign in to Publish an Idea
          </h1>
          <p className="mt-2 text-sm font-normal text-typography-slate leading-relaxed">
            Create or sign in to your builder profile so collaborators know who is behind the vision.
          </p>
          <Link
            to="/auth"
            state={{ from: '/ideas/new' }}
            className="mt-6 inline-flex items-center gap-2 rounded-xl bg-brand-royal px-6 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-brand-deep"
          >
            Sign In / Switch Persona
          </Link>
        </div>
      </div>
    );
  }

  const commitTag = (rawValue: string = tagInput) => {
    const candidates = rawValue
      .split(',')
      .map((part) => part.trim().replace(/^#/, ''))
      .filter(Boolean);

    if (candidates.length === 0) {
      setTagInput('');
      return;
    }

    setTags((prev) => {
      const next = [...prev];
      for (const candidate of candidates) {
        if (next.length >= 8) break;
        if (!next.some((existing) => existing.toLowerCase() === candidate.toLowerCase())) {
          next.push(candidate);
        }
      }
      return next;
    });
    setTagInput('');
  };

  const handleTagInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    if (val.includes(',')) {
      const endsWithComma = val.endsWith(',');
      const parts = val.split(',');
      const toCommit = endsWithComma ? parts.join(',') : parts.slice(0, -1).join(',');
      const remainder = endsWithComma ? '' : parts[parts.length - 1];
      if (toCommit.trim()) {
        commitTag(toCommit);
      }
      setTagInput(remainder);
      return;
    }
    setTagInput(val);
  };

  const handleAddTag = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      commitTag(tagInput);
    }
  };

  const removeTag = (tagToRemove: string) => {
    setTags(tags.filter((t) => t !== tagToRemove));
  };

  const addRoleRow = () => {
    setRoles([
      ...roles,
      {
        role_title: '',
        category: 'frontend',
        spots_available: 1,
        description: '',
      },
    ]);
  };

  const updateRoleRow = <K extends keyof RoleDraft>(
    index: number,
    field: K,
    value: RoleDraft[K]
  ) => {
    setRoles((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, [field]: value } : item))
    );
  };

  const removeRoleRow = (index: number) => {
    setRoles((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handlePublish = async (status: IdeaStatus) => {
    setError(null);
    const isDraft = status === 'draft';

    if (title.trim().length < 5) {
      setError('Idea title must be at least 5 characters long.');
      return;
    }

    if (!isDraft) {
      if (summary.trim().length < 15) {
        setError('Please provide a clear elevator summary (at least 15 characters).');
        return;
      }
      if (description.trim().length < 30) {
        setError('Please provide a detailed description of the problem and vision.');
        return;
      }
      if (isProtected && protectedBlueprint.trim().length < 20) {
        setError(
          'Please provide a Protected Full Blueprint (at least 20 characters) to unlock for approved collaborators.'
        );
        return;
      }
      if (!isProtected && !acknowledgedPublicRisk) {
        setError(
          'Please acknowledge the public visibility warning before publishing without Protected Teaser Mode.'
        );
        return;
      }
    }

    const effectiveSummary =
      summary.trim() || 'Work-in-progress idea draft saved on Ideora.';
    const effectiveDescription =
      description.trim() ||
      'Work-in-progress concept saved as a draft while gathering full details.';
    const canProtectDraft =
      isProtected && (!isDraft || protectedBlueprint.trim().length >= 20);
    const validRoles = roles.filter((r) => r.role_title.trim().length > 0);

    setSubmitting(true);
    try {
      const { data, error: createErr } = await createIdea({
        title,
        summary: effectiveSummary,
        description: effectiveDescription,
        category,
        collaboration_type: collaborationType,
        status,
        tags: tags.length > 0 ? tags : ['Startup'],
        is_protected: canProtectDraft,
        require_view_approval: isProtected,
        protected_blueprint: canProtectDraft ? protectedBlueprint : undefined,
        roles_needed: validRoles,
      });

      if (createErr || !data) {
        throw createErr || new Error('Failed to create idea');
      }

      let starterNote = '';
      if (profile?.role === 'admin' && markAsStarter) {
        const { error: starterErr } = await adminSetIdeaStarterFlag({
          ideaId: data.id,
          isCommunityStarter: true,
          reason: 'Marked as official starter initiative on creation',
        });
        if (starterErr) {
          starterNote =
            ' Note: Visit Admin Center > Idea Moderation (with 2FA verified) to apply the Official Starter badge.';
        }
      }

      setSuccessMessage(
        status === 'draft'
          ? `Idea saved to Drafts! Opening your workspace...${starterNote}`
          : data.moderation_status === 'pending_review'
            ? `Idea submitted and placed in moderation review before public listing.${starterNote}`
            : `Idea published successfully! Opening project workspace...${starterNote}`
      );
      setTimeout(() => {
        navigate(status === 'draft' ? '/dashboard?tab=ideas' : `/ideas/${data.slug}`);
      }, 700);
    } catch (err) {
      setError((err as Error).message);
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
      <SeoHead
        title="Publish an Idea | Ideora"
        description="Publish an unfinished idea and invite collaborators on Ideora."
        canonicalPath="/ideas/new"
        noindex
      />
      <Link
        to="/explore"
        className="inline-flex items-center gap-1.5 text-xs font-bold text-typography-slate hover:text-brand-royal mb-6"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Explore
      </Link>

      <div
        ref={cardTopRef}
        className="rounded-2xl border border-surface-border bg-surface-white p-5 sm:p-8 shadow-sm scroll-mt-20"
      >
        <div className="border-b border-surface-border pb-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="inline-flex items-center gap-2 rounded-full bg-brand-ice px-3 py-1 text-xs font-semibold uppercase tracking-wider text-brand-royal">
              <Lightbulb className="h-3.5 w-3.5" />
              Publish Your Concept
            </div>
            <span className="text-xs font-semibold text-typography-slate">
              Step {currentStep} of 3
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-light text-typography-navy tracking-tight">
            Turn your idea into a collaborative project
          </h1>
          <p className="mt-1 text-sm font-normal text-typography-slate leading-relaxed">
            Define the problem, pick the roles you need, and choose how much stays locked behind Teaser Mode.
          </p>

          {/* 3-Step Clickable Stepper */}
          <nav aria-label="Idea creation steps" className="mt-5">
            <ol className="grid grid-cols-3 gap-2 sm:gap-3">
              {wizardSteps.map((step) => {
                const isActive = currentStep === step.id;
                const isCompleted = currentStep > step.id;
                return (
                  <li key={step.id}>
                    <button
                      type="button"
                      onClick={() => handleJumpToStep(step.id)}
                      className={`h-full w-full rounded-xl border px-2 py-2.5 sm:px-3 text-center sm:text-left transition-all ${
                        isActive
                          ? 'border-brand-royal bg-brand-ice/70 shadow-sm'
                          : isCompleted
                            ? 'border-brand-pale bg-surface-soft/80 hover:border-brand-royal/60'
                            : 'border-surface-border bg-surface-soft/40 hover:border-brand-light'
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row items-center gap-1.5 sm:gap-2.5">
                        <span
                          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                            isActive
                              ? 'bg-brand-royal text-white'
                              : isCompleted
                                ? 'bg-functional-success text-white'
                                : 'bg-surface-border/80 text-typography-slate'
                          }`}
                        >
                          {isCompleted ? <Check className="h-3.5 w-3.5" /> : step.id}
                        </span>
                        <div className="min-w-0">
                          <span
                            className={`block text-[11px] sm:text-xs font-bold leading-tight ${
                              isActive ? 'text-brand-royal' : 'text-typography-navy'
                            }`}
                          >
                            {step.label}
                          </span>
                          <span className="hidden sm:block text-[11px] text-typography-slate leading-tight mt-0.5">
                            {step.shortDesc}
                          </span>
                        </div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>
        </div>

        {showChatOriginBanner && fromConversation && (
          <div className="mt-5 flex items-start justify-between gap-3 rounded-xl border border-brand-pale bg-brand-ice/50 p-4 text-xs text-typography-navy">
            <div className="space-y-0.5">
              <p className="font-semibold text-brand-royal">
                Drafting from your conversation with{' '}
                {fromConversation.partnerUsername
                  ? `@${fromConversation.partnerUsername}`
                  : fromConversation.partnerName || 'your collaborator'}
              </p>
              <p className="text-typography-slate">
                Only a title (5+ characters) is needed to Save as Draft while you refine the details together.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowChatOriginBanner(false)}
              className="text-[11px] font-semibold text-typography-slate hover:text-typography-navy shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {error && (
          <div className="mt-5 flex items-center gap-2 rounded-xl border border-functional-error/30 bg-functional-error-light p-4 text-xs font-semibold text-functional-error">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {successMessage && (
          <div className="mt-5 flex items-center gap-2 rounded-xl border border-functional-success/30 bg-functional-success-light p-4 text-xs font-semibold text-functional-success animate-in fade-in">
            <Sparkles className="h-4 w-4 shrink-0 text-functional-success" />
            <span>{successMessage}</span>
          </div>
        )}

        <div className="mt-6 space-y-6">
          {/* ===============================================================
              STEP 1: THE BASICS
             =============================================================== */}
          {currentStep === 1 && (
            <div className="space-y-6 animate-in fade-in">
              {/* Title & Category */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="md:col-span-2">
                  <label className="block text-xs font-bold text-typography-navy mb-1.5">
                    Idea Title *
                  </label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Open Source AI Pair Programmer for Maintainers"
                    className="w-full rounded-xl border border-surface-border bg-surface-soft px-4 py-2.5 text-sm text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-typography-navy mb-1.5">
                    Domain / Category *
                  </label>
                  <CustomSelect
                    value={category}
                    onChange={setCategory}
                    options={categories.map((c) => ({ label: c, value: c }))}
                    triggerClassName="py-2.5 bg-surface-soft text-sm"
                  />
                </div>
              </div>

              {/* Elevator Summary */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-bold text-typography-navy">
                    One-Sentence Elevator Pitch *
                  </label>
                  <span className="text-[11px] text-typography-muted">
                    {summary.trim().length}/220
                  </span>
                </div>
                <input
                  type="text"
                  maxLength={220}
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder="Concise summary displayed on discovery cards (min 15 chars)"
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-4 py-2.5 text-sm text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              {/* Tags */}
              <div>
                <label className="block text-xs font-bold text-typography-navy mb-1.5">
                  Tech Stack &amp; Topic Tags (Press Enter, comma, or tap Add)
                </label>
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-surface-border bg-surface-soft p-2.5">
                  <Tag className="h-4 w-4 text-typography-muted ml-1 shrink-0" />
                  {tags.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-brand-ice border border-brand-pale px-2.5 py-1 text-xs font-bold text-brand-royal"
                    >
                      #{t}
                      <button
                        type="button"
                        onClick={() => removeTag(t)}
                        className="hover:text-functional-error"
                        aria-label={`Remove ${t}`}
                      >
                        &times;
                      </button>
                    </span>
                  ))}
                  <div className="flex flex-1 items-center gap-2 min-w-[180px]">
                    <input
                      type="text"
                      enterKeyHint="done"
                      value={tagInput}
                      onChange={handleTagInputChange}
                      onKeyDown={handleAddTag}
                      onBlur={() => {
                        if (tagInput.trim()) commitTag(tagInput);
                      }}
                      placeholder="Add tag (e.g. Rust, React, WebGPU)..."
                      className="flex-1 min-w-0 bg-transparent text-xs text-typography-navy focus:outline-none"
                    />
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => commitTag(tagInput)}
                      disabled={!tagInput.trim() || tags.length >= 8}
                      className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-brand-royal px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-brand-deep disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      <Plus className="h-3 w-3" />
                      Add
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ===============================================================
              STEP 2: TEAM & ROLES
             =============================================================== */}
          {currentStep === 2 && (
            <div className="space-y-6 animate-in fade-in">
              {/* Collaboration Model */}
              <div>
                <label className="block text-xs font-bold text-typography-navy mb-2">
                  Collaboration Structure *
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {collaborationTypes.map((ct) => (
                    <button
                      key={ct.value}
                      type="button"
                      onClick={() => setCollaborationType(ct.value)}
                      className={`rounded-xl border p-3.5 text-left transition-all ${
                        collaborationType === ct.value
                          ? 'border-brand-royal bg-brand-ice/60 text-brand-royal shadow-sm'
                          : 'border-surface-border bg-surface-soft text-typography-slate hover:border-brand-light'
                      }`}
                    >
                      <span className="block text-xs font-bold">{ct.label}</span>
                      <span className="mt-1 block text-[11px] opacity-80">
                        {ct.desc}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Dynamic Roles Needed Builder */}
              <div className="border-t border-surface-border pt-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                  <div>
                    <h2 className="text-lg sm:text-xl font-light text-typography-navy flex items-center gap-2">
                      <Users className="h-5 w-5 text-brand-royal" />
                      Open Roles Needed
                    </h2>
                    <p className="text-xs font-normal text-typography-slate">
                      Specify the collaborators and skill sets you are actively recruiting.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleSuggestRoles()}
                      disabled={suggestingRoles}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-brand-royal/30 bg-surface-white px-3 py-1.5 text-xs font-semibold text-brand-royal hover:bg-brand-ice/60 transition-colors disabled:opacity-60"
                    >
                      <Sparkles className={`h-3.5 w-3.5 ${suggestingRoles ? 'animate-pulse' : ''}`} />
                      <span>{suggestingRoles ? 'Suggesting...' : 'Suggest Roles with AI'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={addRoleRow}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-brand-royal/30 bg-brand-ice px-3 py-1.5 text-xs font-semibold text-brand-royal hover:bg-brand-pale/60 transition-colors"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Role
                    </button>
                  </div>
                </div>

                {roleAiMessage && (
                  <div className="mb-4 rounded-xl border border-brand-pale bg-brand-ice/50 px-3.5 py-2 text-xs text-typography-navy flex items-center gap-2">
                    <Sparkles className="h-3.5 w-3.5 text-brand-royal shrink-0" />
                    <span>{roleAiMessage}</span>
                  </div>
                )}

                <div className="space-y-4">
                  {roles.map((role, index) => (
                    <div
                      key={index}
                      className="rounded-xl border border-surface-border bg-surface-soft p-4 space-y-3"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                        <div className="sm:col-span-5">
                          <label className="block text-[11px] font-bold text-typography-slate mb-1">
                            Role Title
                          </label>
                          <input
                            type="text"
                            value={role.role_title}
                            onChange={(e) =>
                              updateRoleRow(index, 'role_title', e.target.value)
                            }
                            placeholder="e.g. Founding Frontend Engineer"
                            className="w-full rounded-lg border border-surface-border bg-surface-white px-3 py-2 text-xs text-typography-navy focus:border-brand-royal focus:outline-none"
                          />
                        </div>

                        <div className="sm:col-span-4">
                          <label className="block text-[11px] font-bold text-typography-slate mb-1">
                            Skill Category
                          </label>
                          <CustomSelect
                            value={role.category}
                            onChange={(val) =>
                              updateRoleRow(index, 'category', val as SkillCategory)
                            }
                            options={skillCategories.map((sc) => ({
                              label: sc.label,
                              value: sc.value,
                            }))}
                            triggerClassName="py-2 text-xs"
                          />
                        </div>

                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-bold text-typography-slate mb-1">
                            Open Spots
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={10}
                            value={role.spots_available}
                            onChange={(e) =>
                              updateRoleRow(
                                index,
                                'spots_available',
                                parseInt(e.target.value, 10) || 1
                              )
                            }
                            className="w-full rounded-lg border border-surface-border bg-surface-white px-3 py-2 text-xs text-typography-navy focus:border-brand-royal focus:outline-none"
                          />
                        </div>

                        <div className="sm:col-span-1 flex justify-end">
                          {roles.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeRoleRow(index)}
                              className="rounded-lg p-2 text-typography-muted hover:bg-functional-error-light hover:text-functional-error transition-colors"
                              title="Remove role"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div>
                        <input
                          type="text"
                          value={role.description}
                          onChange={(e) =>
                            updateRoleRow(index, 'description', e.target.value)
                          }
                          placeholder="Key responsibilities or ideal experience for this role (optional)"
                          className="w-full rounded-lg border border-surface-border bg-surface-white px-3 py-2 text-xs text-typography-navy focus:border-brand-royal focus:outline-none"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {profile?.role === 'admin' && (
                <label className="flex items-start gap-3 rounded-2xl border border-brand-pale bg-brand-ice/40 p-4 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={markAsStarter}
                    onChange={(e) => setMarkAsStarter(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-surface-border text-brand-royal focus:ring-brand-royal"
                  />
                  <div className="space-y-0.5">
                    <span className="text-xs font-bold text-typography-navy flex items-center gap-1.5">
                      <Compass className="h-3.5 w-3.5 text-brand-royal" />
                      Official Open Community / Starter Initiative
                    </span>
                    <p className="text-[11px] text-typography-slate leading-relaxed">
                      Admin option: highlights this idea as an official open-to-adopt starter initiative in Explore under Community Starters.
                    </p>
                  </div>
                </label>
              )}
            </div>
          )}

          {/* ===============================================================
              STEP 3: PRIVACY & STORY (FINAL STEP)
             =============================================================== */}
          {currentStep === 3 && (
            <div className="space-y-6 animate-in fade-in">
              {/* Idea Protection Mode Selector */}
              <div className="rounded-2xl border border-surface-border bg-surface-soft/60 p-4 sm:p-5 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <span className="text-xs font-bold text-typography-navy flex items-center gap-1.5">
                      <ShieldCheck className="h-4 w-4 text-brand-royal" />
                      Idea Protection &amp; Visibility Mode
                    </span>
                    <p className="text-[11px] text-typography-slate mt-0.5 leading-relaxed">
                      View Lock (Stage 1) is ON by default — even signed-in builders must request and receive your approval before reading your full idea. Approving view access does not add them to your team.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setIsProtected(true);
                      setAcknowledgedPublicRisk(false);
                    }}
                    className={`rounded-xl border p-3.5 text-left transition-all ${
                      isProtected
                        ? 'border-brand-royal bg-brand-ice/60 text-brand-royal shadow-sm'
                        : 'border-surface-border bg-surface-white text-typography-slate hover:border-brand-light'
                    }`}
                  >
                    <span className="flex items-center justify-between gap-2 text-xs font-bold">
                      <span className="flex items-center gap-1.5">
                        <Lock className="h-3.5 w-3.5" />
                        Protected Teaser Mode
                      </span>
                      <span className="rounded-full bg-brand-royal/15 px-2 py-0.5 text-[10px] font-semibold text-brand-royal">
                        Recommended
                      </span>
                    </span>
                    <span className="mt-1 block text-[11px] opacity-85">
                      Show teaser &amp; open roles first; unlock full blueprint only for approved collaborators.
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setIsProtected(false)}
                    className={`rounded-xl border p-3.5 text-left transition-all ${
                      !isProtected
                        ? 'border-amber-500 bg-amber-50/70 text-amber-900 shadow-sm dark:bg-amber-950/30 dark:text-amber-200 dark:border-amber-500/60'
                        : 'border-surface-border bg-surface-white text-typography-slate hover:border-amber-400'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 text-xs font-bold">
                      <AlertCircle className="h-3.5 w-3.5" />
                      Standard Public Workspace
                    </span>
                    <span className="mt-1 block text-[11px] opacity-85">
                      Turn off teaser protection and share your full brief with signed-in builders immediately.
                    </span>
                  </button>
                </div>

                {!isProtected && (
                  <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 space-y-2.5 dark:border-amber-600/50 dark:bg-amber-950/30">
                    <div className="flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                      <p className="leading-relaxed">
                        <strong>Warning — Unprotected Idea:</strong> Turning off Protected Teaser Mode exposes your full vision, workflow, and details to any signed-in builder without requiring your approval first. Avoid posting confidential IP or trade secrets here, as others could copy or build on them.
                      </p>
                    </div>
                    <label className="flex items-start gap-2.5 cursor-pointer text-[11px] font-medium text-amber-950 dark:text-amber-100">
                      <input
                        type="checkbox"
                        checked={acknowledgedPublicRisk}
                        onChange={(e) => setAcknowledgedPublicRisk(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                      />
                      <span>
                        I understand the risk of turning off Protected Teaser Mode and want to publish this idea without blueprint protection.
                      </span>
                    </label>
                  </div>
                )}
              </div>

              {/* Full Description / Public Teaser */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-bold text-typography-navy">
                    {isProtected
                      ? 'Public Teaser Overview (Visible to Signed-In Builders) *'
                      : 'Detailed Vision, Problem & Architecture *'}
                  </label>
                  <span className="text-[11px] text-typography-muted">
                    {description.trim().length} chars (min 30)
                  </span>
                </div>
                <textarea
                  rows={isProtected ? 4 : 6}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={
                    isProtected
                      ? 'Share the high-level problem, market opportunity, and what builders can help shape — keep confidential implementation details in the Protected Blueprint below...'
                      : 'Explain the problem you are solving, any prototypes or research completed so far, and what the first milestone looks like...'
                  }
                  className="w-full rounded-xl border border-surface-border bg-surface-soft p-4 text-sm text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none leading-relaxed"
                />
              </div>

              {/* Protected Full Blueprint (when Protected Teaser Mode enabled) */}
              {isProtected && (
                <div className="rounded-2xl border border-brand-pale bg-brand-ice/35 p-4 sm:p-5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-bold text-brand-deep flex items-center gap-1.5">
                      <Lock className="h-3.5 w-3.5 text-brand-royal" />
                      <span>Protected Full Blueprint (Approved Collaborators Only) *</span>
                    </label>
                    <span className="text-[11px] text-typography-muted">
                      {protectedBlueprint.trim().length}/20000
                    </span>
                  </div>
                  <p className="text-[11px] text-typography-slate leading-relaxed">
                    Enforced at the database level: only you and collaborators whose requests you accept can read this section.
                  </p>
                  <textarea
                    rows={5}
                    maxLength={20000}
                    value={protectedBlueprint}
                    onChange={(e) => setProtectedBlueprint(e.target.value)}
                    placeholder="Include system architecture, proprietary workflows, monetization strategy, technical milestones, or sensitive roadmap details..."
                    className="w-full rounded-xl border border-brand-pale bg-surface-white p-4 text-sm text-typography-navy focus:border-brand-royal focus:outline-none leading-relaxed"
                  />
                </div>
              )}

              {/* Compact Ready-to-Publish Summary Strip */}
              <div className="rounded-xl border border-surface-border bg-surface-soft/70 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-typography-slate">
                  <span className="font-bold text-typography-navy truncate max-w-[260px]">
                    {title.trim() || 'Untitled Idea'}
                  </span>
                  <span>&middot;</span>
                  <span>{category}</span>
                  <span>&middot;</span>
                  <span>
                    {roles.filter((r) => r.role_title.trim().length > 0).length} open{' '}
                    {roles.filter((r) => r.role_title.trim().length > 0).length === 1 ? 'role' : 'roles'}
                  </span>
                </div>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    isProtected
                      ? 'bg-brand-ice text-brand-royal'
                      : 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                  }`}
                >
                  {isProtected ? (
                    <>
                      <Lock className="h-3 w-3" />
                      Protected Teaser Mode
                    </>
                  ) : (
                    <>
                      <AlertCircle className="h-3 w-3" />
                      Public Workspace
                    </>
                  )}
                </span>
              </div>
            </div>
          )}

          {/* Wizard Navigation & Submit Actions */}
          <div className="border-t border-surface-border pt-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              {currentStep > 1 && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handlePrevStep}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-surface-border bg-surface-white px-4 py-2.5 text-sm font-semibold text-typography-navy hover:bg-surface-soft transition-colors disabled:opacity-60"
                >
                  <ArrowLeft className="h-4 w-4" />
                  Back
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => handlePublish('draft')}
                className="inline-flex items-center gap-2 rounded-xl border border-surface-border bg-surface-soft px-4 sm:px-5 py-2.5 text-sm font-bold text-typography-slate hover:text-typography-navy hover:bg-surface-light transition-colors disabled:opacity-60"
              >
                <Save className="h-4 w-4" />
                Save as Draft
              </button>

              {currentStep < 3 ? (
                <button
                  type="button"
                  onClick={handleNextStep}
                  className="inline-flex items-center gap-2 rounded-xl bg-brand-royal px-6 py-2.5 text-sm font-bold text-white shadow-md shadow-brand-royal/20 hover:bg-brand-deep transition-all"
                >
                  Continue
                  <ArrowRight className="h-4 w-4" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => handlePublish('seeking_collaborators')}
                  className="inline-flex items-center gap-2 rounded-xl bg-brand-royal px-6 py-2.5 text-sm font-bold text-white shadow-md shadow-brand-royal/20 hover:bg-brand-deep transition-all disabled:opacity-60"
                >
                  <Rocket className="h-4 w-4" />
                  {submitting ? 'Publishing...' : 'Publish & Recruit Builders'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

