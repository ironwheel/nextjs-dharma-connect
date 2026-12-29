import React from 'react';
import { ScriptStep, StepConditionConfig, ScriptContext } from '../components/script/types';
import { promptLookup, isInPool, isBlankAnswer, validateLocation, VOW_DETAILS, REFERENCE_FIELDS } from '../components/script/StepComponents';
import { shouldShowVideoIntroduction } from '../lib/videoDashboard';
import {
    RenderIntroduction,
    RenderVideoIntroduction,
    RenderWrittenTranslation,
    RenderSpokenTranslation,
    RenderJoin,
    RenderMotivation,
    RenderExperience,
    RenderExperienceMeditation,
    RenderExperienceBuddhism,
    RenderRefugeVow,
    RenderPreRefugeVow,
    RenderRefugeSupplication,
    RenderRefugeReminder,
    RenderBodhiVow,
    RenderBodhiSupplication,
    RenderReferences,
    RenderOath,
    RenderLocation,
    RenderWhichRetreats,
    RenderPreferenceNecessity,
    RenderVyOnlineSeries,
    RenderMobilePhone,
    RenderInPersonTeachings,
    RenderInterestedInSetup,
    RenderInterestedInTakedown,
    RenderLrAcc,
    RenderLrAccChoice1,
    RenderLrAccChoice2,
    RenderLrAccChoice3,
    RenderLrAccRoommatePreference,
    RenderLrAccRoommate,
    RenderShareEmail,
    RenderHealthcareProfessional,
    RenderServiceAlready,
    RenderServiceNoQuestion,
    RenderServiceContact,
    RenderAccessibility,
    RenderSupplicationMY,
    RenderSupplicationVY,
    RenderSupplicationGeneric,
    RenderJoinMY,
    RenderJoinVY,
    RenderVisibleSignature,
    RenderSocialMedia,
    RenderSelfCare,
    RenderSeriesCommitment,
    RenderAbhishekaCommitment,
    RenderSave,
    RenderRegister,
} from '../components/script/StepComponents';

/** The student's answers for the current event. */
const eventProgram = (context: ScriptContext): Record<string, any> =>
    context.student?.programs?.[context.event?.aid] || {};

const hasTakenVow = (context: ScriptContext, vow: 'refuge' | 'bodhisattva'): boolean =>
    context.student?.practice?.[`${vow}VowTaken`] === true;

/** Vow question must be answered; a yes also needs the preceptor, place and year. */
const validateVow = (context: ScriptContext, vow: 'refuge' | 'bodhisattva'): string | null => {
    const practice = context.student?.practice || {};
    if (typeof practice[`${vow}VowTaken`] !== 'boolean') return promptLookup(context, 'yesNoRequired');
    if (!hasTakenVow(context, vow)) return null;
    return VOW_DETAILS.some((detail) => isBlankAnswer(practice[`${vow}${detail}`]))
        ? promptLookup(context, 'vowDetailsRequired')
        : null;
};

// Registry mapping step keys to their definition template.
// Use showWhen to show a step only when a previous answer matches (e.g. fieldEquals for yes/no,
// fieldExactlyOneOf for "exactly one of these options selected"). Field paths can use {{eventCode}}.
export const stepRegistry: Record<string, ScriptStep> = {
    'introduction': {
        id: 'introduction',
        type: 'custom',
        component: RenderIntroduction as any,
        field: null as any,
        condition: (context: ScriptContext) => !shouldShowVideoIntroduction(context),
    },
    'videoIntroduction': {
        id: 'videoIntroduction',
        type: 'custom',
        component: RenderVideoIntroduction as any,
        field: null as any,
        condition: (context: ScriptContext) => shouldShowVideoIntroduction(context),
    },
    'writtenTranslation': {
        id: 'writtenTranslation',
        type: 'custom',
        component: RenderWrittenTranslation as any,
        field: 'student.writtenLangPref',
        promptKey: 'writtenTranslation',
        defaultValue: 'English'
    },
    'spokenTranslation': {
        id: 'spokenTranslation',
        type: 'custom',
        component: RenderSpokenTranslation as any,
        field: 'student.spokenLangPref',
        promptKey: 'spokenTranslation',
        defaultValue: 'English'
    },
    'location': {
        id: 'location',
        type: 'custom',
        component: RenderLocation as any,
        field: 'student',
        promptKey: 'location'
    },
    // Same questions as 'location', for scripts where the student may not skip them.
    'locationRequired': {
        id: 'locationRequired',
        type: 'custom',
        component: RenderLocation as any,
        field: 'student',
        promptKey: 'location',
        validation: (_value: any, context: ScriptContext): string | null => validateLocation(context),
    },
    'whichRetreats': {
        id: 'whichRetreats',
        type: 'custom',
        component: RenderWhichRetreats as any,
        field: 'student.programs',
        promptKey: 'whichRetreats',
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const whichRetreats = value?.[eventCode]?.whichRetreats;
            if (!whichRetreats || typeof whichRetreats !== 'object') return promptLookup(context, 'whichRetreatsRequired');
            const hasAny = Object.values(whichRetreats).some(Boolean);
            return hasAny ? null : promptLookup(context, 'whichRetreatsRequired');
        }
    },
    'preferenceNecessity': {
        id: 'preferenceNecessity',
        type: 'custom',
        component: RenderPreferenceNecessity as any,
        field: 'student.programs',
        promptKey: 'prefNec',
        showWhen: {
            type: 'fieldExactlyOneOf',
            field: 'programs.{{eventCode}}.whichRetreats',
            keys: ['vajrayana1', 'vajrayana2']
        },
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const prefNec = value?.[eventCode]?.prefNec;
            if (!prefNec || typeof prefNec !== 'object') return promptLookup(context, 'prefNecRequired');
            const hasOne = Object.values(prefNec).some(Boolean);
            return hasOne ? null : promptLookup(context, 'prefNecRequired');
        }
    },
    'vyOnlineSeries': {
        id: 'vyOnlineSeries',
        type: 'custom',
        component: RenderVyOnlineSeries as any,
        field: 'student.programs',
        promptKey: 'vyOnlineSeries',
        showWhen: {
            type: 'fieldOneOf',
            field: 'programs.{{eventCode}}.whichRetreats',
            keys: ['vajrayana1', 'vajrayana2']
        },
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const vyOnlineSeries = value?.[eventCode]?.vyOnlineSeries;
            if (typeof vyOnlineSeries !== 'boolean') return promptLookup(context, 'yesNoRequired');
            return null;
        }
    },
    'mobilePhone': {
        id: 'mobilePhone',
        type: 'custom',
        component: RenderMobilePhone as any,
        field: 'student.mobilePhone',
        promptKey: 'mobilePhone',
        validation: (value: any, context: ScriptContext): string | null => {
            const s = typeof value === 'string' ? value?.trim() : value;
            return s ? null : promptLookup(context, 'mobilePhoneRequired');
        }
    },
    'inPersonTeachings': {
        id: 'inPersonTeachings',
        type: 'custom',
        component: RenderInPersonTeachings as any,
        field: 'student.inPersonTeachings',
        promptKey: 'inPersonTeachings',
        validation: (value: any, context: ScriptContext): string | null => {
            if (typeof value !== 'boolean') return promptLookup(context, 'yesNoRequired');
            return null;
        }
    },
    'interestedInSetup': {
        id: 'interestedInSetup',
        type: 'custom',
        component: RenderInterestedInSetup as any,
        field: 'student.programs',
        promptKey: 'setup',
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const setup = value?.[eventCode]?.setup;
            if (!setup || typeof setup !== 'object') return promptLookup(context, 'setupRequired');
            const cfg = context.config?.setupConfig as Record<string, { radioGroups?: string[] }> | undefined;
            let exclusiveKey: string | null = null;
            const multiKeys: string[] = [];
            if (cfg) {
                for (const [key, obj] of Object.entries(cfg)) {
                    if (Array.isArray(obj?.radioGroups) && obj.radioGroups.length > 0 && obj.radioGroups.some((k: string) => k !== key)) {
                        exclusiveKey = key;
                        multiKeys.push(...obj.radioGroups);
                        break;
                    }
                }
            }
            const noChecked = exclusiveKey ? !!setup[exclusiveKey] : false;
            const anyMulti = multiKeys.some((k) => setup[k] === true);
            if (noChecked && anyMulti) return promptLookup(context, 'setupRequired');
            if (!noChecked && !anyMulti) return promptLookup(context, 'setupRequired');
            return null;
        }
    },
    'lrAcc': {
        id: 'lrAcc',
        type: 'custom',
        component: RenderLrAcc as any,
        field: 'student.programs',
        promptKey: 'lrAcc',
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const lrAcc = value?.[eventCode]?.lrAcc;
            if (typeof lrAcc !== 'boolean') return promptLookup(context, 'oneOptionRequired');
            return null;
        }
    },
    'lrAccChoice1': {
        id: 'lrAccChoice1',
        type: 'custom',
        component: RenderLrAccChoice1 as any,
        field: 'student.programs',
        promptKey: 'lrAccChoice1',
        showWhen: { type: 'fieldEquals', field: 'programs.{{eventCode}}.lrAcc', value: true },
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const selected = value?.[eventCode]?.lrAccChoice1;
            if (typeof selected !== 'string' || selected.trim() === '') return promptLookup(context, 'oneOptionRequired');
            return null;
        }
    },
    'lrAccChoice2': {
        id: 'lrAccChoice2',
        type: 'custom',
        component: RenderLrAccChoice2 as any,
        field: 'student.programs',
        promptKey: 'lrAccChoice2',
        showWhen: { type: 'fieldEquals', field: 'programs.{{eventCode}}.lrAcc', value: true },
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const selected = value?.[eventCode]?.lrAccChoice2;
            if (typeof selected !== 'string' || selected.trim() === '') return promptLookup(context, 'oneOptionRequired');
            return null;
        }
    },
    'lrAccChoice3': {
        id: 'lrAccChoice3',
        type: 'custom',
        component: RenderLrAccChoice3 as any,
        field: 'student.programs',
        promptKey: 'lrAccChoice3',
        condition: (context: ScriptContext): boolean => {
            const eventCode = context.event?.aid;
            if (!eventCode) return false;
            const prog = context.student?.programs?.[eventCode] || {};
            if (prog.lrAcc !== true) return false;

            const housing = context.config?.housingConfig || {};
            const c1 = typeof prog.lrAccChoice1 === 'string' ? prog.lrAccChoice1 : '';
            const c2 = typeof prog.lrAccChoice2 === 'string' ? prog.lrAccChoice2 : '';
            const isBedroom = (k: string) => !!k && (housing as any)?.[k]?.bedroom === true;
            const isNonBedroom = (k: string) => !!k && !isBedroom(k);

            const hasBedroom = isBedroom(c1) || isBedroom(c2);
            const hasAnyNonBedroom = isNonBedroom(c1) || isNonBedroom(c2);
            return hasBedroom && !hasAnyNonBedroom;
        },
        showWhen: { type: 'fieldEquals', field: 'programs.{{eventCode}}.lrAcc', value: true },
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const selected = value?.[eventCode]?.lrAccChoice3;
            if (typeof selected !== 'string' || selected.trim() === '') return promptLookup(context, 'oneOptionRequired');
            return null;
        }
    },
    'lrAccRoommatePreference': {
        id: 'lrAccRoommatePreference',
        type: 'custom',
        component: RenderLrAccRoommatePreference as any,
        field: 'student.programs',
        promptKey: 'lrAccRoommatePreference',
        condition: (context: ScriptContext): boolean => {
            const eventCode = context.event?.aid;
            if (!eventCode) return false;
            const prog = context.student?.programs?.[eventCode] || {};
            if (prog.lrAcc !== true) return false;
            const housing = context.config?.housingConfig || {};
            const c1 = typeof prog.lrAccChoice1 === 'string' ? prog.lrAccChoice1 : '';
            const c2 = typeof prog.lrAccChoice2 === 'string' ? prog.lrAccChoice2 : '';
            const isBedroom = (k: string) => !!k && (housing as any)?.[k]?.bedroom === true;
            return isBedroom(c1) || isBedroom(c2);
        },
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const pref = value?.[eventCode]?.lrAccRoommatePreference;
            if (typeof pref !== 'boolean') return promptLookup(context, 'oneOptionRequired');
            return null;
        }
    },
    'lrAccRoommate': {
        id: 'lrAccRoommate',
        type: 'custom',
        component: RenderLrAccRoommate as any,
        field: 'student.programs',
        promptKey: 'lrAccRoommate',
        condition: (context: ScriptContext): boolean => {
            const eventCode = context.event?.aid;
            if (!eventCode) return false;
            const prog = context.student?.programs?.[eventCode] || {};
            if (prog.lrAcc !== true) return false;
            // Show only when choice1 or choice2 is a bedroom option.
            const housing = context.config?.housingConfig || {};
            const c1 = typeof prog.lrAccChoice1 === 'string' ? prog.lrAccChoice1 : '';
            const c2 = typeof prog.lrAccChoice2 === 'string' ? prog.lrAccChoice2 : '';
            const isBedroom = (k: string) => !!k && (housing as any)?.[k]?.bedroom === true;
            return isBedroom(c1) || isBedroom(c2);
        },
        showWhen: { type: 'fieldEquals', field: 'programs.{{eventCode}}.lrAccRoommatePreference', value: true },
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const roommate = value?.[eventCode]?.lrAccRoommate;
            const s = typeof roommate === 'string' ? roommate.trim() : '';
            if (!s) return promptLookup(context, 'roommateRequired');
            return null;
        }
    },
    'interestedInTakedown': {
        id: 'interestedInTakedown',
        type: 'custom',
        component: RenderInterestedInTakedown as any,
        field: 'student.programs',
        promptKey: 'interestedInTakedown',
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const interestedInTakedown = value?.[eventCode]?.interestedInTakedown;
            if (typeof interestedInTakedown !== 'boolean') return promptLookup(context, 'yesNoRequired');
            return null;
        }
    },
    'shareEmail': {
        id: 'shareEmail',
        type: 'custom',
        component: RenderShareEmail as any,
        field: 'student.programs',
        promptKey: 'shareEmail',
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const shareEmail = value?.[eventCode]?.shareEmail;
            if (typeof shareEmail !== 'boolean') return promptLookup(context, 'yesNoRequired');
            return null;
        }
    },
    'healthcareProfessional': {
        id: 'healthcareProfessional',
        type: 'custom',
        component: RenderHealthcareProfessional as any,
        field: 'student.healthcareProfessional',
        promptKey: 'healthcareProfessional',
        validation: (value: any, context: ScriptContext): string | null => {
            if (typeof value !== 'boolean') return promptLookup(context, 'yesNoRequired');
            if (value === true) {
                const training = typeof context.student?.healthcareTraining === 'string' ? context.student.healthcareTraining.trim() : '';
                if (!training) return promptLookup(context, 'trainingRequired');
            }
            return null;
        }
    },
    'serviceAlready': {
        id: 'serviceAlready',
        type: 'custom',
        component: RenderServiceAlready as any,
        field: 'student.programs',
        promptKey: 'serviceAlready',
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const serviceAlready = value?.[eventCode]?.serviceAlready;
            if (typeof serviceAlready !== 'boolean') return promptLookup(context, 'yesNoRequired');
            if (serviceAlready === true) {
                const role = typeof value?.[eventCode]?.serviceAlreadyResponse === 'string'
                    ? value[eventCode].serviceAlreadyResponse.trim()
                    : '';
                if (!role) return promptLookup(context, 'roleRequired');
            }
            return null;
        }
    },
    'serviceNoQuestion': {
        id: 'serviceNoQuestion',
        type: 'custom',
        component: RenderServiceNoQuestion as any,
        field: 'student.programs',
        promptKey: 'service',
        showWhen: { type: 'fieldEquals', field: 'programs.{{eventCode}}.serviceAlready', value: false },
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const service = value?.[eventCode]?.service;
            if (!service || typeof service !== 'object') return promptLookup(context, 'serviceNoQuestionRequired');
            const happySelected = service.happy === true;
            const otherCount = Object.entries(service).filter(
                ([key, v]) => key !== 'happy' && v === true
            ).length;
            // happy is mutually exclusive; state with happy + others is invalid
            if (happySelected && otherCount > 0) return promptLookup(context, 'serviceNoQuestionRequired');
            // either happy OR at least 3 non-happy options must be selected
            if (!happySelected && otherCount < 3) return promptLookup(context, 'serviceNoQuestionRequired');
            return null;
        }
    },
    'serviceContact': {
        id: 'serviceContact',
        type: 'custom',
        component: RenderServiceContact as any,
        field: 'student.programs',
        promptKey: 'serviceContact',
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const contact = value?.[eventCode]?.serviceContact;
            if (!contact || typeof contact !== 'object') return promptLookup(context, 'serviceContactRequired');
            const selected = Object.values(contact).filter((v) => v === true).length;
            return selected === 1 ? null : promptLookup(context, 'serviceContactRequired');
        }
    },
    'accessiblity': {
        id: 'accessiblity',
        type: 'custom',
        component: RenderAccessibility as any,
        field: 'student.accessibility',
        promptKey: 'accessibility',
        validation: (value: any, context: ScriptContext): string | null => {
            if (typeof value !== 'boolean') return promptLookup(context, 'yesNoRequired');
            if (value === true && !context.config?.noAccessibilityDetails) {
                const details = context.student?.accessibilityDetails;
                if (details == null || String(details).trim() === '') {
                    return promptLookup(context, 'accessibilityDetailsRequired');
                }
            }
            return null;
        }
    },
    'supplication': {
        id: 'supplication',
        type: 'custom',
        component: RenderSupplicationGeneric as any,
        field: null as any,
        promptKey: 'supplicationTitle',
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const prog = context.student?.programs?.[eventCode] || {};
            const joinVal = prog.join;
            const visible = prog.visible;

            if (joinVal !== true) {
                return promptLookup(context, 'joinRequired');
            }

            if (typeof visible !== 'boolean') {
                return promptLookup(context, 'yesNoRequired');
            }

            return null;
        }
    },
    'supplicationMY': {
        id: 'supplicationMY',
        type: 'custom',
        component: RenderSupplicationMY as any,
        field: null as any,
        promptKey: 'supplicationTitleMY',
        showWhen: {
            type: 'fieldOneOf',
            field: 'programs.{{eventCode}}.whichRetreats',
            keys: ['mahayana']
        },
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const prog = context.student?.programs?.[eventCode] || {};
            const joinVal = prog.joinMY;
            const visible = prog.visible;

            if (joinVal !== true) {
                // Join must be explicitly confirmed "Yes" to proceed, but does NOT use yesNoRequired prompt key.
                return promptLookup(context, 'joinRequired');
            }

            if (typeof visible !== 'boolean') {
                // Only the visibleSignature prompt uses the generic yes/no required message.
                return promptLookup(context, 'yesNoRequired');
            }

            return null;
        }
    },
    'joinMY': {
        id: 'joinMY',
        type: 'custom',
        component: RenderJoinMY as any,
        field: 'student.programs',
        promptKey: 'joinMY',
        // Now rendered as part of the supplicationMY step; hide this standalone step.
        condition: () => false
    },
    'supplicationVY': {
        id: 'supplicationVY',
        type: 'custom',
        component: RenderSupplicationVY as any,
        field: null as any,
        promptKey: 'supplicationTitleVY',
        showWhen: {
            type: 'fieldOneOf',
            field: 'programs.{{eventCode}}.whichRetreats',
            keys: ['vajrayana1', 'vajrayana2']
        },
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const prog = context.student?.programs?.[eventCode] || {};
            const joinVal = prog.joinVY;
            const visible = prog.visible;

            if (joinVal !== true) {
                return promptLookup(context, 'joinRequired');
            }

            if (typeof visible !== 'boolean') {
                return promptLookup(context, 'yesNoRequired');
            }

            return null;
        }
    },
    'joinVY': {
        id: 'joinVY',
        type: 'custom',
        component: RenderJoinVY as any,
        field: 'student.programs',
        promptKey: 'joinVY',
        condition: () => false
    },
    'visibleSignature': {
        id: 'visibleSignature',
        type: 'custom',
        component: RenderVisibleSignature as any,
        field: 'student.programs',
        promptKey: 'visibleSignature',
        condition: () => false
    },
    'socialMedia': {
        id: 'socialMedia',
        type: 'custom',
        component: RenderSocialMedia as any,
        field: 'student.programs',
        promptKey: 'socialMedia',
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const checked = value?.[eventCode]?.socialMedia === true;
            if (!checked) return promptLookup(context, 'agreeRequired');
            return null;
        }
    },
    'selfCare': {
        id: 'selfCare',
        type: 'custom',
        component: RenderSelfCare as any,
        field: 'student.programs',
        promptKey: 'selfCare',
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const checked = value?.[eventCode]?.selfCare === true;
            if (!checked) return promptLookup(context, 'agreeRequired');
            return null;
        }
    },
    'seriesCommitment': {
        id: 'seriesCommitment',
        type: 'custom',
        component: RenderSeriesCommitment as any,
        field: 'student.programs',
        promptKey: 'seriesCommitment',
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const checked = value?.[eventCode]?.seriesCommitment === true;
            if (!checked) return promptLookup(context, 'agreeRequired');
            return null;
        }
    },
    'abhishekaCommitment': {
        id: 'abhishekaCommitment',
        type: 'custom',
        component: RenderAbhishekaCommitment as any,
        field: 'student.programs',
        promptKey: 'abhishekaCommitment',
        condition: (context: ScriptContext) => !isInPool(context, 'amitayus-abhisheka'),
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const checked = value?.[eventCode]?.abhishekaCommitment === true;
            if (!checked) return promptLookup(context, 'agreeRequired');
            return null;
        }
    },
    'save': {
        id: 'save',
        type: 'custom',
        component: RenderSave as any,
        field: null as any,
        promptKey: 'mustSave'
    },
    'register': {
        id: 'register',
        type: 'custom',
        component: RenderRegister as any,
        field: 'student.programs',
        promptKey: 'register',
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const joinVal = value?.[eventCode]?.join;
            if (typeof joinVal !== 'boolean') return promptLookup(context, 'yesNoRequired');
            if (joinVal !== true) return promptLookup(context, 'joinRequired');
            return null;
        }
    },
    'join': {
        id: 'join',
        type: 'custom',
        component: RenderJoin as any,
        field: 'student',
        promptKey: 'join'
    },
    'motivation': {
        id: 'motivation',
        type: 'custom',
        component: RenderMotivation as any,
        field: 'student.programs',
        promptKey: 'motivation',
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const text = value?.[eventCode]?.motivation;
            if (!text || String(text).trim() === '') return promptLookup(context, 'motivationRequired');
            return null;
        }
    },
    'experience': {
        id: 'experience',
        type: 'custom',
        component: RenderExperience as any,
        field: 'student.programs',
        promptKey: 'experience',
        validation: (value: any, context: ScriptContext): string | null => {
            const eventCode = context.event?.aid;
            if (!eventCode) return null;
            const text = value?.[eventCode]?.experience;
            if (!text || String(text).trim() === '') return promptLookup(context, 'experienceRequired');
            return null;
        }
    },
    'oath': {
        id: 'oath',
        type: 'custom',
        component: RenderOath as any,
        field: 'student.programs',
        promptKey: 'oath'
    },
    // The two experience questions and the references are only for students who are not already known
    // to us, i.e. not in the refuge-or-oath pool.
    'experienceMeditation': {
        id: 'experienceMeditation',
        type: 'custom',
        component: RenderExperienceMeditation as any,
        field: 'student.programs',
        promptKey: 'experienceMeditation',
        condition: (context: ScriptContext) => !isInPool(context, 'refuge-or-oath'),
        validation: (_value: any, context: ScriptContext): string | null =>
            isBlankAnswer(eventProgram(context).experienceMeditation) ? promptLookup(context, 'experienceMeditationRequired') : null,
    },
    'experienceBuddhism': {
        id: 'experienceBuddhism',
        type: 'custom',
        component: RenderExperienceBuddhism as any,
        field: 'student.programs',
        promptKey: 'experienceBuddhism',
        condition: (context: ScriptContext) => !isInPool(context, 'refuge-or-oath'),
        validation: (_value: any, context: ScriptContext): string | null =>
            isBlankAnswer(eventProgram(context).experienceBuddhism) ? promptLookup(context, 'experienceRequired') : null,
    },
    'refugeVow': {
        id: 'refugeVow',
        type: 'custom',
        component: RenderRefugeVow as any,
        field: 'student.practice',
        promptKey: 'refugeVowTaken',
        validation: (_value: any, context: ScriptContext): string | null =>
            validateVow(context, 'refuge'),
    },
    // Students without refuge are asked about the pre-refuge event and their personal supplication;
    // those who already have it only see the reminder about retaking refuge.
    'preRefugeVow': {
        id: 'preRefugeVow',
        type: 'custom',
        component: RenderPreRefugeVow as any,
        field: 'student.programs',
        promptKey: 'preRefuge',
        condition: (context: ScriptContext) => !hasTakenVow(context, 'refuge'),
        validation: (_value: any, context: ScriptContext): string | null =>
            typeof eventProgram(context).preRefuge !== 'boolean' ? promptLookup(context, 'yesNoRequired') : null,
    },
    'refugeSupplication': {
        id: 'refugeSupplication',
        type: 'custom',
        component: RenderRefugeSupplication as any,
        field: 'student.programs',
        promptKey: 'personalRefugeSupplication',
        condition: (context: ScriptContext) => !hasTakenVow(context, 'refuge'),
        validation: (_value: any, context: ScriptContext): string | null =>
            eventProgram(context).personalRefugeSupplication !== true ? promptLookup(context, 'agreeRequired') : null,
    },
    'refugeReminder': {
        id: 'refugeReminder',
        type: 'custom',
        component: RenderRefugeReminder as any,
        field: 'student.programs',
        promptKey: 'retakeRefugeReminder',
        condition: (context: ScriptContext) => hasTakenVow(context, 'refuge'),
        validation: (_value: any, context: ScriptContext): string | null =>
            eventProgram(context).retakeRefugeReminder !== true ? promptLookup(context, 'agreeRequired') : null,
    },
    'bodhiVow': {
        id: 'bodhiVow',
        type: 'custom',
        component: RenderBodhiVow as any,
        field: 'student.practice',
        promptKey: 'bodhisattvaVowTaken',
        validation: (_value: any, context: ScriptContext): string | null =>
            validateVow(context, 'bodhisattva'),
    },
    'bodhiSupplication': {
        id: 'bodhiSupplication',
        type: 'custom',
        component: RenderBodhiSupplication as any,
        field: 'student.programs',
        promptKey: 'supplicateForBodhisattvaVow',
        condition: (context: ScriptContext) => !hasTakenVow(context, 'bodhisattva'),
        validation: (_value: any, context: ScriptContext): string | null =>
            typeof eventProgram(context).supplicateForBodhisattvaVow !== 'boolean' ? promptLookup(context, 'yesNoRequired') : null,
    },
    // Not asked of students already known through an earlier refuge event or the oath.
    'references': {
        id: 'references',
        type: 'custom',
        component: RenderReferences as any,
        field: 'student',
        promptKey: 'references',
        condition: (context: ScriptContext) => !isInPool(context, 'refuge-or-oath'),
        validation: (_value: any, context: ScriptContext): string | null =>
            REFERENCE_FIELDS.some((field) => isBlankAnswer(context.student?.[field])) ? promptLookup(context, 'referencesRequired') : null,
    },
};

/** Step key can be a string (id only) or { id, showWhen? } to override condition from script/event config */
export function getScriptSteps(stepKeys: (string | { id: string; showWhen?: StepConditionConfig })[]): ScriptStep[] {
    return stepKeys.map(entry => {
        const key = typeof entry === 'string' ? entry : entry.id;
        const step = stepRegistry[key];
        if (!step) {
            console.warn(`Step definition not found for key: ${key}`);
            return { id: key, type: 'info', promptKey: `Missing definition for ${key}` } as ScriptStep;
        }
        const base = { ...step };
        if (typeof entry === 'object' && entry.showWhen !== undefined) {
            base.showWhen = entry.showWhen;
        }
        return base;
    });
}
