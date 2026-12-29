import React, { useCallback, useEffect, useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import {
    getTableItem,
    getTableItemOrNull,
    getAllTableItemsFiltered,
    getAllTableItems,
    putTableItem,
    recordRegistrationActivity,
    deleteTableItemWithSortKey,
    checkEligibility,
    completeOffering,
    sumInstallmentPaymentsCents,
    applyInstallmentsLimitFeeToSelectedRetreats,
} from 'sharedFrontend';
import { ScriptEngine } from '../components/script/ScriptEngine';
import { promptLookup } from '../components/script/StepComponents';
import { getScriptSteps, stepRegistry } from '../config/stepRegistry';
import { ScriptDefinition, ScriptContext, ScriptStep } from '../components/script/types';
import { Offer } from '../components/Offer';
import { HeartGiftAnonymous } from '../components/HeartGiftAnonymous';
import { useTheme, type ThemeId } from '../context/ThemeContext';
import {
    getHeartGiftServiceCredentials,
    isHeartGiftMode,
    resolveHeartGiftSubEvent,
    getHeartGiftOverrideOid,
    isHeartGiftConfig,
    DEFAULT_HEART_GIFT_OFFERING_CONFIG_KEY,
    type OfferingConfigLike,
} from '../lib/heartGiftConstants';
import { isAllSubeventsCompleteNoVideos, isVideoDashboardEvent } from '../lib/videoDashboard';
import { eventRequiresOffering, offeringSubEventNames } from '../lib/offeringModeConstants';

/** True if paymentIntentId appears on a subevent entry or nested installments line (stateless installments). */
function offeringHistoryRecordsPaymentIntent(history: Record<string, any> | undefined, paymentIntentId: string): boolean {
    if (!history || typeof paymentIntentId !== 'string') return false;
    for (const entry of Object.values(history)) {
        if (!entry || typeof entry !== 'object') continue;
        if ((entry as any).offeringIntent === paymentIntentId) return true;
        const inst = (entry as any).installments;
        if (inst && typeof inst === 'object') {
            for (const line of Object.values(inst)) {
                if (line && typeof line === 'object' && (line as any).offeringIntent === paymentIntentId) return true;
            }
        }
    }
    return false;
}

/** One row per storage field for debug table. displayPath uses "events"; storagePath is path into student (no "student." prefix). */
function getStepStorageRows(stepId: string, eventCode: string): Array<{ scriptStep: string; displayPath: string; storagePath: string | null }> {
    const ev = `student.events[${eventCode}]`;
    const rows: Record<string, Array<{ scriptStep: string; displayPath: string; storagePath: string | null }>> = {
        introduction: [{ scriptStep: 'introduction', displayPath: '(no data stored)', storagePath: null }],
        writtenTranslation: [{ scriptStep: 'writtenTranslation', displayPath: 'student.writtenLangPref', storagePath: 'writtenLangPref' }],
        spokenTranslation: [{ scriptStep: 'spokenTranslation', displayPath: 'student.spokenLangPref', storagePath: 'spokenLangPref' }],
        location: [
            { scriptStep: 'location', displayPath: 'student.country', storagePath: 'country' },
            { scriptStep: 'location', displayPath: 'student.stateProvince', storagePath: 'stateProvince' },
            { scriptStep: 'location', displayPath: 'student.city', storagePath: 'city' },
        ],
        locationRequired: [
            { scriptStep: 'locationRequired', displayPath: 'student.country', storagePath: 'country' },
            { scriptStep: 'locationRequired', displayPath: 'student.stateProvince', storagePath: 'stateProvince' },
            { scriptStep: 'locationRequired', displayPath: 'student.city', storagePath: 'city' },
        ],
        whichRetreats: [{ scriptStep: 'whichRetreats', displayPath: `${ev}.whichRetreats`, storagePath: `programs.${eventCode}.whichRetreats` }],
        preferenceNecessity: [{ scriptStep: 'preferenceNecessity', displayPath: `${ev}.prefNec`, storagePath: `programs.${eventCode}.prefNec` }],
        vyOnlineSeries: [{ scriptStep: 'vyOnlineSeries', displayPath: `${ev}.vyOnlineSeries`, storagePath: `programs.${eventCode}.vyOnlineSeries` }],
        mobilePhone: [{ scriptStep: 'mobilePhone', displayPath: 'student.mobilePhone', storagePath: 'mobilePhone' }],
        inPersonTeachings: [{ scriptStep: 'inPersonTeachings', displayPath: 'student.inPersonTeachings', storagePath: 'inPersonTeachings' }],
        interestedInSetup: [{ scriptStep: 'interestedInSetup', displayPath: `${ev}.setup`, storagePath: `programs.${eventCode}.setup` }],
        interestedInTakedown: [{ scriptStep: 'interestedInTakedown', displayPath: `${ev}.interestedInTakedown`, storagePath: `programs.${eventCode}.interestedInTakedown` }],
        healthcareProfessional: [
            { scriptStep: 'healthcareProfessional', displayPath: 'student.healthcareProfessional', storagePath: 'healthcareProfessional' },
            { scriptStep: 'healthcareProfessional', displayPath: 'student.healthcareTraining', storagePath: 'healthcareTraining' },
        ],
        serviceAlready: [
            { scriptStep: 'serviceAlready', displayPath: `${ev}.serviceAlready`, storagePath: `programs.${eventCode}.serviceAlready` },
            { scriptStep: 'serviceAlready', displayPath: `${ev}.serviceAlreadyResponse`, storagePath: `programs.${eventCode}.serviceAlreadyResponse` },
        ],
        serviceNoQuestion: [{ scriptStep: 'serviceNoQuestion', displayPath: `${ev}.service`, storagePath: `programs.${eventCode}.service` }],
        serviceContact: [{ scriptStep: 'serviceContact', displayPath: `${ev}.serviceContact`, storagePath: `programs.${eventCode}.serviceContact` }],
        accessiblity: [
            { scriptStep: 'accessiblity', displayPath: 'student.accessibility', storagePath: 'accessibility' },
            { scriptStep: 'accessiblity', displayPath: 'student.accessibilityDetails', storagePath: 'accessibilityDetails' },
        ],
        supplicationMY: [
            { scriptStep: 'supplicationMY', displayPath: `${ev}.joinMY`, storagePath: `programs.${eventCode}.joinMY` },
            { scriptStep: 'supplicationMY', displayPath: `${ev}.visible`, storagePath: `programs.${eventCode}.visible` },
        ],
        joinMY: [{ scriptStep: 'joinMY', displayPath: `${ev}.joinMY`, storagePath: `programs.${eventCode}.joinMY` }],
        supplicationVY: [
            { scriptStep: 'supplicationVY', displayPath: `${ev}.joinVY`, storagePath: `programs.${eventCode}.joinVY` },
            { scriptStep: 'supplicationVY', displayPath: `${ev}.visible`, storagePath: `programs.${eventCode}.visible` },
        ],
        joinVY: [{ scriptStep: 'joinVY', displayPath: `${ev}.joinVY`, storagePath: `programs.${eventCode}.joinVY` }],
        visibleSignature: [{ scriptStep: 'visibleSignature', displayPath: `${ev}.visible`, storagePath: `programs.${eventCode}.visible` }],
        socialMedia: [{ scriptStep: 'socialMedia', displayPath: `${ev}.socialMedia`, storagePath: `programs.${eventCode}.socialMedia` }],
        selfCare: [{ scriptStep: 'selfCare', displayPath: `${ev}.selfCare`, storagePath: `programs.${eventCode}.selfCare` }],
        experienceMeditation: [{ scriptStep: 'experienceMeditation', displayPath: `${ev}.experienceMeditation`, storagePath: `programs.${eventCode}.experienceMeditation` }],
        experienceBuddhism: [{ scriptStep: 'experienceBuddhism', displayPath: `${ev}.experienceBuddhism`, storagePath: `programs.${eventCode}.experienceBuddhism` }],
        refugeVow: ['VowTaken', 'VowPreceptor', 'VowPlace', 'VowYear'].map((detail) => (
            { scriptStep: 'refugeVow', displayPath: `student.practice.refuge${detail}`, storagePath: `practice.refuge${detail}` }
        )),
        preRefugeVow: [{ scriptStep: 'preRefugeVow', displayPath: `${ev}.preRefuge`, storagePath: `programs.${eventCode}.preRefuge` }],
        refugeSupplication: [{ scriptStep: 'refugeSupplication', displayPath: `${ev}.personalRefugeSupplication`, storagePath: `programs.${eventCode}.personalRefugeSupplication` }],
        refugeReminder: [{ scriptStep: 'refugeReminder', displayPath: `${ev}.retakeRefugeReminder`, storagePath: `programs.${eventCode}.retakeRefugeReminder` }],
        bodhiVow: ['VowTaken', 'VowPreceptor', 'VowPlace', 'VowYear'].map((detail) => (
            { scriptStep: 'bodhiVow', displayPath: `student.practice.bodhisattva${detail}`, storagePath: `practice.bodhisattva${detail}` }
        )),
        bodhiSupplication: [{ scriptStep: 'bodhiSupplication', displayPath: `${ev}.supplicateForBodhisattvaVow`, storagePath: `programs.${eventCode}.supplicateForBodhisattvaVow` }],
        motivation: [{ scriptStep: 'motivation', displayPath: `${ev}.motivation`, storagePath: `programs.${eventCode}.motivation` }],
        references: ['ref1Name', 'ref1EMail', 'ref2Name', 'ref2EMail'].map((field) => (
            { scriptStep: 'references', displayPath: `student.${field}`, storagePath: field }
        )),
        shareEmail: [{ scriptStep: 'shareEmail', displayPath: `${ev}.shareEmail`, storagePath: `programs.${eventCode}.shareEmail` }],
        supplication: [
            { scriptStep: 'supplication', displayPath: `${ev}.join`, storagePath: `programs.${eventCode}.join` },
            { scriptStep: 'supplication', displayPath: `${ev}.visible`, storagePath: `programs.${eventCode}.visible` },
        ],
        save: [
            { scriptStep: 'save', displayPath: `${ev}.join`, storagePath: `programs.${eventCode}.join` },
            { scriptStep: 'save', displayPath: `${ev}.submitCount`, storagePath: `programs.${eventCode}.submitCount` },
            { scriptStep: 'save', displayPath: `${ev}.submitTime`, storagePath: `programs.${eventCode}.submitTime` },
            { scriptStep: 'save', displayPath: `${ev}.saved`, storagePath: `programs.${eventCode}.saved` },
        ],
        register: [{ scriptStep: 'register', displayPath: `${ev}.join`, storagePath: `programs.${eventCode}.join` }],
    };
    return rows[stepId] ?? [{ scriptStep: stepId, displayPath: '—', storagePath: null }];
}

function getValue(obj: any, storagePath: string | null): any {
    if (storagePath == null) return undefined;
    const parts = storagePath.split('.');
    let current: any = obj;
    for (const p of parts) {
        if (current == null || typeof current !== 'object') return undefined;
        current = current[p];
    }
    return current;
}

function formatDisplayValue(val: any): string {
    if (val === undefined || val === null) return '—';
    if (typeof val === 'boolean') return val ? 'true' : 'false';
    if (typeof val === 'string' || typeof val === 'number') return String(val);
    try {
        const s = JSON.stringify(val);
        return s.length > 80 ? s.slice(0, 77) + '...' : s;
    } catch {
        return String(val);
    }
}

function currencySymbol(currency: string): string {
    return currency === 'USD' ? '$' : currency === 'CAD' ? '$' : currency === 'EUR' ? '€' : '$';
}

function formatAmount(amountCents: number, currency: string): string {
    return `${currencySymbol(currency)}${(amountCents / 100).toFixed(2)} ${currency}`;
}

/** Bare amount for prompt substitution, where the prompt text supplies its own currency symbol/code. */
function formatPlainAmount(amountCents: number): string {
    const digits = amountCents % 100 === 0 ? 0 : 2;
    return (amountCents / 100).toLocaleString('en-US', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
    });
}

function sanitizePromptHtml(raw: string): string {
    if (!raw) return '';
    return String(raw)
        .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, '')
        .replace(/\son\w+="[^"]*"/gi, '')
        .replace(/\son\w+='[^']*'/gi, '')
        .replace(/\s(href|src)=["']\s*javascript:[^"']*["']/gi, ' $1="#"');
}

function HtmlPrompt({ html, className }: { html: string; className?: string }) {
    return <div className={className} dangerouslySetInnerHTML={{ __html: sanitizePromptHtml(html) }} />;
}

/** Same subevent key as Offer.tsx installments (retreat if present, else earliest dated subevent). */
function getInstallmentsSubEventNameForEvent(event: any): string {
    if (event?.subEvents?.retreat) return 'retreat';
    const subEvents = event?.subEvents ? Object.entries(event.subEvents) : [];
    const withDate = subEvents.map(([name, se]: [string, any]) => {
        const d = se?.date;
        const t =
            typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)
                ? new Date(d + 'T12:00:00').getTime()
                : Number.MAX_SAFE_INTEGER;
        return { name, t };
    });
    withDate.sort((a, b) => a.t - b.t);
    return withDate[0]?.name || (subEvents[0]?.[0] as string) || 'retreat';
}

function installmentsPersonLineTotals(
    program: any,
    event: any,
    subEventName: string,
): { maximumDueCents: number; offeredSoFarCents: number; balanceDueCents: number; cashDueCents: number } | null {
    const whichRetreatsConfig = event?.config?.whichRetreatsConfig || {};
    const whichRetreats = program?.whichRetreats || {};
    const selectedRetreats = Object.keys(whichRetreats).filter((k) => whichRetreats[k] === true);
    if (selectedRetreats.length === 0) return null;
    for (const k of selectedRetreats) {
        if (!whichRetreatsConfig[k]) return null;
    }
    const retreatsForTotals = applyInstallmentsLimitFeeToSelectedRetreats(
        selectedRetreats,
        program,
        event?.config?.offeringLimitFeeCount,
    );
    let maximumDueCents = 0;
    let cashDueCents = 0;
    for (const retreatKey of retreatsForTotals) {
        const cfg = whichRetreatsConfig[retreatKey];
        const total = Number(cfg?.offeringTotal ?? 0);
        const cashTotal = Number(cfg?.offeringCashTotal ?? 0);
        maximumDueCents += Math.max(0, Math.round((total - cashTotal) * 100));
        cashDueCents += Math.max(0, Math.round(cashTotal * 100));
    }
    const historyEntry = program?.offeringHistory?.[subEventName] || {};
    const installmentHistory = historyEntry?.installments || {};
    const offeredSoFarCents = sumInstallmentPaymentsCents(installmentHistory);
    const balanceDueCents = Math.max(0, maximumDueCents - offeredSoFarCents);
    return { maximumDueCents, offeredSoFarCents, balanceDueCents, cashDueCents };
}

async function fetchFafAggregatedInstallmentTotals(
    student: any,
    event: any,
    activeEventCode: string,
    pid: string,
    hash: string,
): Promise<{ offeringsReceivedCents: number; balanceDueCents: number; cashDueCents: number }> {
    const subEventName = getInstallmentsSubEventNameForEvent(event);
    let offeringsReceivedCents = 0;
    let balanceDueCents = 0;
    let cashDueCents = 0;
    const self = installmentsPersonLineTotals(student?.programs?.[activeEventCode], event, subEventName);
    if (self) {
        offeringsReceivedCents += self.offeredSoFarCents;
        balanceDueCents += self.balanceDueCents;
        cashDueCents += self.cashDueCents;
    }
    const fafIds = Array.isArray(student?.faf) ? student.faf : [];
    for (const fid of fafIds) {
        try {
            const f = await getTableItem('students', fid, pid, hash);
            if (!f || (f as any).redirected) continue;
            const fp = (f as any).programs?.[activeEventCode];
            if (fp?.join !== true) continue;
            const t = installmentsPersonLineTotals(fp, event, subEventName);
            if (t) {
                offeringsReceivedCents += t.offeredSoFarCents;
                balanceDueCents += t.balanceDueCents;
                cashDueCents += t.cashDueCents;
            }
        } catch {
            /* skip missing FAF row */
        }
    }
    return { offeringsReceivedCents, balanceDueCents, cashDueCents };
}

/**
 * Does this person still owe an offering for the event? Applies the same per-presentation
 * completion rules the routing effect applies to the registrant, so a FAF member is judged
 * the same way the registrant is.
 *
 * Returns false for a person the offer screen could not collect from anyway — no retreat
 * selections, or selections missing from the event config — since routing them to the offer
 * screen would only strand them on its configuration error.
 */
function personOwesOfferingForEvent(prog: any, event: any): boolean {
    if (!prog || typeof prog !== 'object') return false;
    const presentation = event?.config?.offeringPresentation as string | undefined;
    const offeringHistory = prog?.offeringHistory || {};
    if (presentation === 'installments' || presentation === 'installmentsTotalOrMore') {
        const totals = installmentsPersonLineTotals(
            prog,
            event,
            getInstallmentsSubEventNameForEvent(event),
        );
        return totals !== null && totals.balanceDueCents > 0;
    }
    if (presentation === 'nextAndRemaining') {
        return offeringSubEventNames(event).some((name) => !offeringHistory[name]);
    }
    // Every other presentation is settled by a single offering, matching the registrant's rule.
    return Object.keys(offeringHistory).length === 0;
}

const THEMES: { id: ThemeId; label: string; subtitle: string }[] = [
    { id: 'light', label: 'Light', subtitle: 'clean, neutral' },
    { id: 'meadow', label: 'Meadow', subtitle: 'warm, natural' },
    { id: 'dark', label: 'Dark', subtitle: 'immersive, elegant' },
];

export default function Home() {
    const router = useRouter();
    const { theme, setTheme } = useTheme();
    const { pid, hash, eventCode, aid, mode, subEvent: subEventQuery } = router.query;

    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [data, setData] = useState<{ student: any, event: any, prompts: any, pools: any[], signers?: Record<string, string[]> } | null>(null);
    const [scriptDef, setScriptDef] = useState<ScriptDefinition | null>(null);
    const [anonymousHeartGift, setAnonymousHeartGift] = useState<{
        subEventKey: string;
        offeringConfig: OfferingConfigLike;
        servicePid: string;
        serviceHash: string;
    } | null>(null);

    const heartGiftMode = isHeartGiftMode(mode);

    // Normalize event code (prefer 'eventCode', fallback to legacy 'aid')
    const activeEventCode = (eventCode || aid) as string;
    const studentPid = pid as string;
    const studentHash = hash as string;
    const subEventParam = Array.isArray(subEventQuery) ? subEventQuery[0] : subEventQuery;

    useEffect(() => {
        if (!router.isReady) return;

        if (heartGiftMode) {
            if (!activeEventCode) {
                setError('Missing required URL parameter (eventCode).');
                setLoading(false);
                return;
            }
            const heartGiftCreds = getHeartGiftServiceCredentials();
            if (!heartGiftCreds) {
                setError(
                    'Heart gift is not configured on this server (NEXT_PUBLIC_HEART_GIFT_PID / NEXT_PUBLIC_HEART_GIFT_HASH).',
                );
                setLoading(false);
                return;
            }
            const svcPid = heartGiftCreds.pid;
            const svcHash = heartGiftCreds.hash;

            async function loadHeartGift() {
                try {
                    const [eventData, eventPrompts, defaultPrompts] = await Promise.all([
                        getTableItem('events', activeEventCode, svcPid, svcHash),
                        getAllTableItemsFiltered('prompts', 'aid', activeEventCode, svcPid, svcHash),
                        getAllTableItemsFiltered('prompts', 'aid', 'default', svcPid, svcHash),
                    ]);
                    if (!eventData || (eventData as any).redirected) {
                        throw new Error('Event not found or access denied.');
                    }

                    const resolved = resolveHeartGiftSubEvent(eventData, subEventParam);
                    if ('error' in resolved) {
                        setError(resolved.error);
                        setLoading(false);
                        return;
                    }

                    // A missing row surfaces as a request error; treat it as "not configured".
                    const getRowOrNull = async (resource: string, id: string): Promise<any> => {
                        try {
                            return await getTableItem(resource, id, svcPid, svcHash);
                        } catch (rowErr) {
                            console.error(`Heart gift: could not read ${resource}/${id}`, rowErr);
                            return null;
                        }
                    };

                    // Per-subevent override, else the config-table default. The default is only
                    // read when no override exists.
                    let oid = getHeartGiftOverrideOid(eventData.subEvents?.[resolved.subEventKey]);
                    if (!oid) {
                        const defaultRow = await getRowOrNull('config', DEFAULT_HEART_GIFT_OFFERING_CONFIG_KEY);
                        const defaultValue =
                            defaultRow && !defaultRow.redirected && typeof defaultRow.value === 'string'
                                ? defaultRow.value.trim()
                                : '';
                        oid = defaultValue || null;
                    }
                    if (!oid) {
                        setError('Heart gift is not configured for this event.');
                        setLoading(false);
                        return;
                    }

                    const offeringConfig: OfferingConfigLike | null = await getRowOrNull('offering-config', oid);
                    if (!offeringConfig || (offeringConfig as any).redirected || !isHeartGiftConfig(offeringConfig)) {
                        setError('Heart gift is not configured for this event.');
                        setLoading(false);
                        return;
                    }

                    const eventList = Array.isArray(eventPrompts) ? eventPrompts : [];
                    const defaultList = Array.isArray(defaultPrompts) ? defaultPrompts : [];
                    const promptsListArray = [...eventList, ...defaultList];

                    setAnonymousHeartGift({
                        subEventKey: resolved.subEventKey,
                        offeringConfig,
                        servicePid: svcPid,
                        serviceHash: svcHash,
                    });
                    setData({
                        student: { id: svcPid, programs: {} },
                        event: eventData,
                        prompts: promptsListArray,
                        pools: [],
                        signers: {},
                    });
                    setScriptDef({ steps: [] });
                    setLoading(false);

                    const rawPi = router.query.payment_intent;
                    const paymentIntentId = Array.isArray(rawPi) ? rawPi[0] : rawPi;
                    if (typeof paymentIntentId === 'string' && paymentIntentId) {
                        setPhase('stripeCapture');
                    } else {
                        setPhase('anonymousHeartGift');
                    }
                } catch (err: any) {
                    console.error('Heart gift load failed', err);
                    setError(err.message || 'Failed to load heart gift.');
                    setLoading(false);
                }
            }

            loadHeartGift();
            return;
        }

        if (!activeEventCode || !studentPid || !studentHash) {
            setError("Missing required URL parameters (pid, hash, eventCode).");
            setLoading(false);
            return;
        }

        async function loadData() {
            try {
                // Fetch student, event, prompts (event + default), and eligibility pools
                const [studentData, eventData, eventPrompts, defaultPrompts, pools, signersList] = await Promise.all([
                    getTableItem('students', studentPid, studentPid, studentHash),
                    getTableItem('events', activeEventCode, studentPid, studentHash),
                    getAllTableItemsFiltered('prompts', 'aid', activeEventCode, studentPid, studentHash),
                    getAllTableItemsFiltered('prompts', 'aid', 'default', studentPid, studentHash),
                    getAllTableItems('pools', studentPid, studentHash),
                    getAllTableItems('signers', studentPid, studentHash),
                ]);

                const eventList = Array.isArray(eventPrompts) ? eventPrompts : [];
                const defaultList = Array.isArray(defaultPrompts) ? defaultPrompts : [];
                const promptsListArray = [...eventList, ...defaultList];
                const poolsArray = Array.isArray(pools) ? pools : [];
                const signersByAid: Record<string, string[]> = {};
                if (Array.isArray(signersList) && !('redirected' in signersList)) {
                    (signersList as { name?: string; aid?: string }[]).forEach((row) => {
                        const aid = row.aid;
                        const name = row.name;
                        if (aid != null && name != null) {
                            if (!signersByAid[aid]) signersByAid[aid] = [];
                            signersByAid[aid].push(name);
                        }
                    });
                }

                setData({ student: studentData, event: eventData, prompts: promptsListArray, pools: poolsArray, signers: signersByAid });

                // Build Script Definition
                let steps: ScriptStep[] = [];
                // Check if event has inline script definition (optional override)
                if (eventData.config && eventData.config.scriptSteps) {
                    steps = getScriptSteps(eventData.config.scriptSteps);
                }
                // Otherwise lookup script by name from 'scripts' table
                else if (eventData.config && eventData.config.scriptName) {
                    const scriptRecord = await getTableItem('scripts', eventData.config.scriptName, studentPid, studentHash);
                    // access 'steps' property from script record
                    if (scriptRecord && scriptRecord.steps) {
                        steps = getScriptSteps(scriptRecord.steps);
                    } else {
                        console.warn(`Script not found or empty for name: ${eventData.config.scriptName}`);
                    }
                }

                if (steps.length > 0) {
                    const prefixSteps = isVideoDashboardEvent(eventData)
                        ? [stepRegistry['videoIntroduction'], stepRegistry['introduction']]
                        : [stepRegistry['introduction']];
                    setScriptDef({ steps: [...prefixSteps, ...steps] });
                } else {
                    console.warn("No scriptSteps found in event config or scripts table.");
                    setScriptDef({ steps: [] });
                }

                setLoading(false);
            } catch (err: any) {
                console.error("Data load failed", err);
                setError(err.message || "Failed to load registration data.");
                setLoading(false);
            }
        }

        loadData();
    }, [router.isReady, activeEventCode, studentPid, studentHash, heartGiftMode, subEventParam, router.query.payment_intent]);

    // Initial theme from event config (default meadow). In test mode, skip so theme can be chosen on the test config page.
    useEffect(() => {
        if (!data?.event?.config) return;
        if (!heartGiftMode && data?.student?.debug?.registerTest === true) return;
        const raw = data.event.config.registrationTheme;
        const themeId: ThemeId = raw === 'dark' || raw === 'light' || raw === 'meadow' ? raw : 'meadow';
        setTheme(themeId);
    }, [data?.event?.config?.registrationTheme, data?.student?.debug?.registerTest, heartGiftMode, setTheme]);

    /** Refetch student so phase effect sees up-to-date offeringHistory (e.g. after same-page payment completion). */
    const refetchStudent = useCallback(async () => {
        if (!studentPid || !studentHash) return;
        try {
            const studentData = await getTableItem('students', studentPid, studentPid, studentHash);
            if (studentData && !(studentData as any).redirected) {
                setData((prev) => (prev ? { ...prev, student: studentData } : prev));
            }
        } catch (err) {
            console.error('Refetch student after offering failed', err);
        }
    }, [studentPid, studentHash]);

    // Determine Initial Phase
    const [phase, setPhase] = useState<
        | 'loading'
        | 'testModeConfig'
        | 'applicationPeriodClosed'
        | 'noVideosAvailable'
        | 'join'
        | 'offer'
        | 'stripeCapture'
        | 'debugTable'
        | 'acceptanceThankYouWarm'
        | 'acceptanceThankYouCold'
        | 'offeringCompleteCold'
        | 'anonymousHeartGift'
    >('loading');
    const [stripeCaptureStatus, setStripeCaptureStatus] = useState<'idle' | 'processing' | 'success' | 'error'>('idle');
    const [stripeCaptureError, setStripeCaptureError] = useState<string | null>(null);
    /** When phase is offeringCompleteCold: 'warm' = just completed via Stripe callback this session; 'cold' = loaded with existing offering. */
    const [offeringCompleteVariant, setOfferingCompleteVariant] = useState<'warm' | 'cold'>('cold');

    /**
     * Whether any joined FAF member still owes an offering. Routing needs this to choose between
     * the offer screen and the terminal completion card: the registrant can be fully settled while
     * a FAF member is not, and the offer screen is the only place that balance can be paid.
     * 'unknown' until the FAF rows have been read.
     */
    const [fafOutstanding, setFafOutstanding] = useState<'unknown' | 'none' | 'owing'>('unknown');

    /** Installments totals across registrant + joined FAF (loaded async on offering completion screen). */
    const [fafAggregatedInstallments, setFafAggregatedInstallments] = useState<{
        offeringsReceivedCents: number;
        balanceDueCents: number;
        cashDueCents: number;
    } | null>(null);

    // Test mode config: clear student data options, oath pool eligibility override
    const [testModeClearStudent, setTestModeClearStudent] = useState(false);
    const [testModeClearStudentKeepPrograms, setTestModeClearStudentKeepPrograms] = useState(false);
    const [testModeClearOfferingHistoryOnly, setTestModeClearOfferingHistoryOnly] = useState(false);
    const [testModeOathEligibility, setTestModeOathEligibility] = useState<'actual' | 'true' | 'false'>('actual');
    const [testModeConfigAccepted, setTestModeConfigAccepted] = useState(false);

    // Resolve whether any joined FAF member still owes an offering, for the routing effect below.
    // Never resets to 'unknown' once resolved, so a reload after a payment does not re-hold routing.
    useEffect(() => {
        if (!data?.student || !data?.event) return;
        const fafIds = Array.isArray(data.student.faf) ? data.student.faf : [];
        if (heartGiftMode || fafIds.length === 0 || !eventRequiresOffering(data.event)) {
            setFafOutstanding('none');
            return;
        }
        let cancelled = false;
        (async () => {
            let owing = false;
            for (const fid of fafIds) {
                try {
                    const f = await getTableItem('students', fid, studentPid, studentHash);
                    if (!f || (f as any).redirected) continue;
                    const fp = (f as any).programs?.[activeEventCode];
                    // Only a joined FAF member can be offered for (matches Offer's canOffer).
                    if (fp?.join !== true) continue;
                    if (personOwesOfferingForEvent(fp, data.event)) {
                        owing = true;
                        break;
                    }
                } catch {
                    /* skip unreadable FAF row */
                }
            }
            if (!cancelled) setFafOutstanding(owing ? 'owing' : 'none');
        })();
        return () => {
            cancelled = true;
        };
    }, [data?.student, data?.event, activeEventCode, studentPid, studentHash, heartGiftMode]);

    useEffect(() => {
        if (!data?.student || !data?.event) return;
        if (phase !== 'offeringCompleteCold') {
            setFafAggregatedInstallments(null);
            return;
        }
        const offeringPres = data.event?.config?.offeringPresentation as string | undefined;
        if (offeringPres !== 'installments' && offeringPres !== 'installmentsTotalOrMore') {
            setFafAggregatedInstallments(null);
            return;
        }
        let cancelled = false;
        (async () => {
            try {
                const agg = await fetchFafAggregatedInstallmentTotals(
                    data.student,
                    data.event,
                    activeEventCode,
                    studentPid,
                    studentHash,
                );
                if (!cancelled) setFafAggregatedInstallments(agg);
            } catch {
                if (!cancelled) setFafAggregatedInstallments(null);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [phase, data?.student, data?.event, activeEventCode, studentPid, studentHash]);

    useEffect(() => {
        if (!data) return;
        if (heartGiftMode) return;

        const { student, event } = data;

        // Stripe callback: URL has payment_intent.
        // If this PaymentIntent is already recorded in offeringHistory, skip capture and
        // let the normal offer/completion logic run (hasAnyOffering + unpaid subevents).
        // Otherwise, route through the stripeCapture phase and avoid double-processing.
        if (router.query.payment_intent) {
            const rawPi = router.query.payment_intent;
            const paymentIntentId = Array.isArray(rawPi) ? rawPi[0] : rawPi;
            const progForPi = student.programs?.[activeEventCode];
            const historyForPi = progForPi?.offeringHistory || {};
            const alreadyAccounted =
                typeof paymentIntentId === 'string' &&
                offeringHistoryRecordsPaymentIntent(historyForPi as Record<string, any>, paymentIntentId);

            if (!alreadyAccounted) {
                if (
                    phase === 'stripeCapture' ||
                    phase === 'acceptanceThankYouWarm' ||
                    phase === 'acceptanceThankYouCold'
                ) {
                    return;
                }
                setPhase('stripeCapture');
                return;
            }
            // Fall through when alreadyAccounted === true
        }

        // Check if already joined (supplication step complete: join and visibility must both be set)
        const prog = student.programs?.[activeEventCode];
        const hasJoinYes = prog?.join === true || prog?.joinMY === true || prog?.joinVY === true;
        const hasVisibility = typeof prog?.visible === 'boolean';
        const isJoined = hasJoinYes && hasVisibility;
        const isRegistrationComplete = prog?.saved === true || isJoined;
        const accepted = prog?.accepted;
        const offerOnly = event.config?.offerOnly;
        const needAcceptance = event.config?.needAcceptance === true;

        // Test mode: always show config landing first (until user clicks Start Registration Test).
        if (student?.debug?.registerTest === true && !testModeConfigAccepted) {
            setPhase('testModeConfig');
            return;
        }

        // Application period closed: block new registration unless student already joined or has allow override.
        const applicationPeriodClosed = event.config?.applicationPeriodClosed === true;
        const hasProgramJoin = prog?.join === true || prog?.joinMY === true || prog?.joinVY === true;
        const hasAllowOverride = prog?.allow === true;
        if (applicationPeriodClosed && !hasProgramJoin && !hasAllowOverride) {
            if (phase !== 'stripeCapture' && phase !== 'debugTable') {
                if (phase !== 'applicationPeriodClosed') {
                    setPhase('applicationPeriodClosed');
                }
                return;
            }
        }

        // All subevents complete but no videos: block new registration unless student already joined.
        if (isAllSubeventsCompleteNoVideos(event) && !hasProgramJoin) {
            if (phase !== 'stripeCapture' && phase !== 'debugTable') {
                if (phase !== 'noVideosAvailable') {
                    setPhase('noVideosAvailable');
                }
                return;
            }
        }

        const hasAnyOffering =
            !!prog?.offeringHistory && Object.keys(prog.offeringHistory).length > 0;

        // For nextAndRemaining: only show terminal "offeringCompleteCold" when all subevents are paid.
        const offeringPresentation = event.config?.offeringPresentation as string | undefined;
        const offeringHistory = prog?.offeringHistory || {};
        const unpaidSubEvents = offeringSubEventNames(event).filter((name) => !offeringHistory[name]);
        const hasUnpaidSubEvents = unpaidSubEvents.length > 0;

        const whichRetreatsConfig = event.config?.whichRetreatsConfig || {};
        const whichRetreats = prog?.whichRetreats || {};
        const selectedRetreats = Object.keys(whichRetreats).filter((k) => whichRetreats[k] === true);
        const retreatsForDue = applyInstallmentsLimitFeeToSelectedRetreats(
            selectedRetreats,
            prog,
            event.config?.offeringLimitFeeCount,
        );
        const installmentsDueCents = retreatsForDue.reduce((sum: number, retreatKey: string) => {
            const cfg = whichRetreatsConfig?.[retreatKey];
            const total = Number(cfg?.offeringTotal ?? 0);
            const cash = Number(cfg?.offeringCashTotal ?? 0);
            return sum + Math.max(0, Math.round((total - cash) * 100));
        }, 0);
        const installmentsOfferedCents = Object.values(offeringHistory || {}).reduce((sum: number, subEntry: any) => {
            return sum + sumInstallmentPaymentsCents(subEntry?.installments);
        }, 0);
        const installmentsStatus: 'incomplete' | 'complete' | 'overpaid' =
            installmentsOfferedCents > installmentsDueCents
                ? 'overpaid'
                : installmentsOfferedCents >= installmentsDueCents && installmentsDueCents > 0
                    ? 'complete'
                    : 'incomplete';

        // Does the registrant still owe anything?
        // - nextAndRemaining: owes until all subevents are paid
        // - installments: owes until the combined selected-retreat balance is fully paid
        // - otherwise: a single recorded offering settles them
        const selfOwesOffering =
            offeringPresentation === 'nextAndRemaining'
                ? hasUnpaidSubEvents
                : offeringPresentation === 'installments' || offeringPresentation === 'installmentsTotalOrMore'
                    ? installmentsStatus !== 'complete'
                    : false;

        // If an offering has already been recorded for this event, show the terminal completion
        // card only once the whole party is settled. A settled registrant does not mean a settled
        // family: a joined FAF member may still owe, and the offer screen is the only place that
        // balance can be paid.
        if (hasAnyOffering) {
            const fafIds = Array.isArray(student.faf) ? student.faf : [];
            // Hold the current phase rather than flashing the completion card while FAF loads.
            if (!selfOwesOffering && fafIds.length > 0 && fafOutstanding === 'unknown') {
                return;
            }
            if (selfOwesOffering || fafOutstanding === 'owing') {
                // Do not override the just-completed warm card; only redirect to offer
                // when we're not currently showing the warm completion variant.
                if (!(phase === 'offeringCompleteCold' && offeringCompleteVariant === 'warm')) {
                    if (phase !== 'offer') {
                        setPhase('offer');
                    }
                }
            } else {
                if (phase !== 'offeringCompleteCold' && phase !== 'debugTable') {
                    setPhase('offeringCompleteCold');
                    setOfferingCompleteVariant('cold');
                }
            }
            return;
        }

        // Preserve post-script screens set by handleLastStepNext (before saved/isJoined is visible on next fetch).
        if (
            (phase === 'offeringCompleteCold' && offeringCompleteVariant === 'warm') ||
            phase === 'acceptanceThankYouWarm'
        ) {
            return;
        }

        const routeAfterRegistration = () => {
            if (needAcceptance) {
                if (accepted === true) {
                    if (eventRequiresOffering(event)) {
                        setPhase('offer');
                    } else {
                        setOfferingCompleteVariant('cold');
                        setPhase('offeringCompleteCold');
                    }
                } else {
                    setPhase('acceptanceThankYouCold');
                }
            } else if (eventRequiresOffering(event)) {
                setPhase('offer');
            } else {
                setOfferingCompleteVariant('cold');
                setPhase('offeringCompleteCold');
            }
        };

        if (offerOnly) {
            if (eventRequiresOffering(event)) {
                setPhase('offer');
            } else {
                setOfferingCompleteVariant('cold');
                setPhase('offeringCompleteCold');
            }
            return;
        }
        // Only leave the join script when registration was explicitly saved (last step),
        // or when loading a returning session. isJoined alone can become true mid-script
        // (e.g. supplication visible) before handleLastStepNext persists the record.
        if (isRegistrationComplete) {
            if (phase === 'loading' || (phase === 'join' && prog?.saved === true)) {
                routeAfterRegistration();
            }
            return;
        }
        setPhase('join');
    }, [data, router.query, activeEventCode, testModeConfigAccepted, phase, offeringCompleteVariant, heartGiftMode, fafOutstanding]);

    // Stripe capture phase: after Stripe redirects back with payment_intent in the URL.
    useEffect(() => {
        if (phase !== 'stripeCapture') return;
        if (!data) return;

        const rawPi = router.query.payment_intent;
        const paymentIntentId = Array.isArray(rawPi) ? rawPi[0] : rawPi;
        if (!paymentIntentId || typeof paymentIntentId !== 'string') return;
        // Only run capture once per load; do not loop on error.
        if (stripeCaptureStatus !== 'idle') return;

        const capturePid = heartGiftMode && anonymousHeartGift ? anonymousHeartGift.servicePid : studentPid;
        const captureHash = heartGiftMode && anonymousHeartGift ? anonymousHeartGift.serviceHash : studentHash;

        const runCapture = async () => {
            try {
                setStripeCaptureStatus('processing');
                setStripeCaptureError(null);

                // Optional: if redirect_status is present and not succeeded, don't attempt completion.
                const redirectStatus = router.query.redirect_status;
                if (redirectStatus && redirectStatus !== 'succeeded') {
                    throw new Error('Stripe reported that the payment was not completed. No charge was finalized.');
                }

                // Load transaction/cart from offering-transactions table.
                const tx = await getTableItemOrNull('offering-transactions', paymentIntentId, capturePid, captureHash);
                if (!tx || (tx as any).redirected) {
                    throw new Error('We could not find your payment record. If you just paid, please wait a moment and refresh, or contact support with your Payment Intent ID.');
                }

                // If backend already marked this as succeeded (e.g. user reloaded callback URL), show thank-you.
                if ((tx as any).status === 'succeeded') {
                    setStripeCaptureStatus('success');
                    if (heartGiftMode) {
                        setPhase('anonymousHeartGift');
                    } else {
                        setOfferingCompleteVariant('cold');
                        setPhase('offeringCompleteCold');
                    }
                    return;
                }

                const cart = (tx as any).cart || [];
                const eventCodeForTx = (tx as any).eventCode || activeEventCode;
                const subEventNames = heartGiftMode && anonymousHeartGift
                    ? [anonymousHeartGift.subEventKey]
                    : Object.keys(data.event?.subEvents || {});

                await completeOffering(capturePid, captureHash, {
                    paymentIntentId,
                    pid: capturePid,
                    eventCode: eventCodeForTx,
                    cart,
                    subEventNames,
                    skipStudentHistory: heartGiftMode || (tx as any).anonymousHeartGift === true,
                });

                setStripeCaptureStatus('success');
                if (heartGiftMode) {
                    setPhase('anonymousHeartGift');
                } else {
                    setOfferingCompleteVariant('warm');
                    setPhase('offeringCompleteCold');
                }
            } catch (err: any) {
                console.error('Stripe capture completion failed', err);
                setStripeCaptureStatus('error');
                setStripeCaptureError(err.message || 'Failed to finalize your offering. Please contact support.');
            }
        };

        runCapture();
    }, [
        phase,
        data,
        router.query.payment_intent,
        router.query.redirect_status,
        activeEventCode,
        studentPid,
        studentHash,
        stripeCaptureStatus,
        heartGiftMode,
        anonymousHeartGift,
    ]);

    const handleScriptChange = (path: string, value: any) => {
        if (!data) return;

        const newStudent = JSON.parse(JSON.stringify(data.student));
        const pathFromStudent = path.startsWith('student.') ? path.slice(8) : path;
        const parts = pathFromStudent.split('.');
        let current: any = newStudent;
        for (let i = 0; i < parts.length - 1; i++) {
            if (!current[parts[i]]) current[parts[i]] = {};
            current = current[parts[i]];
        }
        current[parts[parts.length - 1]] = value;

        // When visible signature changes: optimistically update displayed signers, then persist and refetch
        const visibleMatch = path.match(/^student\.programs\.([^.]+)\.visible$/);
        if (visibleMatch) {
            const eventCode = visibleMatch[1];
            const name = [newStudent.first, newStudent.last].filter(Boolean).join(' ').trim();
            const event = data.event;
            const whichRetreatsConfig = event?.config?.whichRetreatsConfig;
            const whichRetreats = newStudent.programs?.[eventCode]?.whichRetreats || {};
            const aids: string[] = whichRetreatsConfig
                ? [
                    ...(whichRetreats.mahayana ? [`${eventCode}-my`] : []),
                    ...(whichRetreats.vajrayana1 || whichRetreats.vajrayana2 ? [`${eventCode}-vy`] : []),
                ]
                : [eventCode];
            if (aids.length === 0) aids.push(eventCode);

            const prevSigners = data.signers ?? {};
            const nextSigners = { ...prevSigners };
            for (const aid of aids) {
                const list = [...(nextSigners[aid] ?? [])];
                if (value === true && name && !list.includes(name)) {
                    list.push(name);
                    nextSigners[aid] = list;
                } else if (value === false && name) {
                    nextSigners[aid] = list.filter((n) => n !== name);
                }
            }
            setData({ ...data, student: newStudent, signers: nextSigners });

            (async () => {
                try {
                    for (const aid of aids) {
                        if (value === true) {
                            if (name) {
                                await putTableItem('signers', encodeURIComponent(name), { name, aid }, studentPid, studentHash);
                            }
                        } else {
                            await deleteTableItemWithSortKey('signers', 'name', name, 'aid', aid, studentPid, studentHash);
                        }
                    }
                    const signersList = await getAllTableItems('signers', studentPid, studentHash);
                    const signersByAid: Record<string, string[]> = {};
                    if (Array.isArray(signersList) && !('redirected' in signersList)) {
                        (signersList as { name?: string; aid?: string }[]).forEach((row) => {
                            const a = row.aid;
                            const n = row.name;
                            if (a != null && n != null) {
                                if (!signersByAid[a]) signersByAid[a] = [];
                                signersByAid[a].push(n);
                            }
                        });
                    }
                    setData((prev) => (prev ? { ...prev, signers: signersByAid } : prev));
                } catch (err: any) {
                    console.error('Signers table update failed', err);
                }
            })();
        } else {
            setData({ ...data, student: newStudent });
        }
    };

    const handleJoinComplete = async () => {
        // Optimistic update
        if (!data) return;
        const newStudent = { ...data.student };
        if (!newStudent.programs) newStudent.programs = {};
        if (!newStudent.programs[activeEventCode]) newStudent.programs[activeEventCode] = {};
        newStudent.programs[activeEventCode].join = true;

        // In reality, the 'Join' script should have already saved this via API calls in its last step
        // But we ensure local state reflects it to switch phase
        setData({ ...data, student: newStudent });
        if (eventRequiresOffering(data.event)) {
            setPhase('offer');
        } else {
            setOfferingCompleteVariant('warm');
            setPhase('offeringCompleteCold');
        }
    };

    const handleShowDebugTable = () => {
        setPhase('debugTable');
    };

    const handleTestModeConfigContinue = async () => {
        if (!data) return;
        setTestModeConfigAccepted(true);
        let student = data.student;
        let didMutateStudent = false;
        if (testModeClearStudent) {
            const keepKeys = ['id', 'first', 'last', 'email', 'debug'];
            student = Object.fromEntries(
                keepKeys.filter((k) => student[k] !== undefined).map((k) => [k, student[k]])
            ) as any;
            didMutateStudent = true;
        } else if (testModeClearStudentKeepPrograms) {
            const keepKeys = ['id', 'first', 'last', 'email', 'debug', 'programs'];
            student = Object.fromEntries(
                keepKeys.filter((k) => student[k] !== undefined).map((k) => [k, student[k]])
            ) as any;
            didMutateStudent = true;
        } else if (testModeClearOfferingHistoryOnly) {
            student = JSON.parse(JSON.stringify(student));
            const programs = student.programs || {};
            if (programs[activeEventCode]) {
                const eventProgram = { ...programs[activeEventCode] };
                if (Object.prototype.hasOwnProperty.call(eventProgram, 'offeringHistory')) {
                    delete eventProgram.offeringHistory;
                }
                programs[activeEventCode] = eventProgram;
            }
            student.programs = programs;
            didMutateStudent = true;
        }

        if (didMutateStudent) {
            try {
                await putTableItem('students', studentPid, student, studentPid, studentHash);
            } catch (err: any) {
                console.error('Failed to persist test mode student reset option', err);
                // Keep local state update so test mode can still proceed.
            }
        }
        setData({ ...data, student });
        // Re-run normal phase determination after test config is accepted.
        setPhase('loading');
    };

    const handleLastStepNext = async () => {
        if (!data) return;
        const student = JSON.parse(JSON.stringify(data.student));
        student.programs = student.programs || {};
        if (!student.programs[activeEventCode]) student.programs[activeEventCode] = {};
        const eventProgram = student.programs[activeEventCode];
        // Event-level join is required by auto-accept and eligibility rules. Retreat-specific
        // flags (joinMY/joinVY) are set during the script; join must also be set on completion.
        eventProgram.join = true;
        eventProgram.submitCount = (eventProgram.submitCount ?? 0) + 1;
        eventProgram.submitTime = new Date().toISOString();
        eventProgram.saved = true;

        const needAcceptance = data.event?.config?.needAcceptance === true;
        const isTestMode = data.student?.debug?.registerTest === true;

        if (isTestMode) {
            setData({ ...data, student });
            if (needAcceptance) {
                setPhase('acceptanceThankYouWarm');
            } else {
                setOfferingCompleteVariant('warm');
                setPhase('offeringCompleteCold');
            }
            return;
        }
        try {
            await putTableItem('students', studentPid, student, studentPid, studentHash);
            void recordRegistrationActivity(activeEventCode, studentPid, studentHash);
            setData({ ...data, student });
            if (needAcceptance) {
                setPhase('acceptanceThankYouWarm');
            } else if (eventRequiresOffering(data.event)) {
                setPhase('offer');
            } else {
                setOfferingCompleteVariant('warm');
                setPhase('offeringCompleteCold');
            }
        } catch (err: any) {
            console.error('Save failed on last step', err);
        }
    };

    if (error) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-reg-page text-reg-error">
                <div className="p-4 border border-reg-error rounded bg-reg-error-bg">
                    <h1 className="text-xl font-bold mb-2">Error</h1>
                    <p>{error}</p>
                </div>
            </div>
        );
    }

    if (loading || phase === 'loading') {
        return (
            <div className="min-h-screen flex items-center justify-center bg-reg-page text-reg-text">
                <div className="animate-pulse">
                    {heartGiftMode ? 'Loading heart gift...' : 'Loading Registration...'}
                </div>
            </div>
        );
    }

    if (!data || (!scriptDef && !heartGiftMode)) return null;

    if (heartGiftMode && anonymousHeartGift) {
        const hgContext: ScriptContext = {
            student: data.student,
            event: data.event,
            config: data.event.config,
            prompts: data.prompts,
            pools: data.pools,
            signers: data.signers || {},
            pid: anonymousHeartGift.servicePid,
            hash: anonymousHeartGift.serviceHash,
            onComplete: async () => {},
        };
        const titleText = promptLookup(hgContext, 'title') || data.event.name || 'Heart Gift';
        const titleLines = titleText.split(/<br\s*\/?>/i);
        const heartGiftTitleRaw = promptLookup(hgContext, 'heartGiftTitle');
        const heartGiftTitleText =
            heartGiftTitleRaw && !heartGiftTitleRaw.endsWith('-unknown') ? heartGiftTitleRaw : '';
        const heartGiftCaptureDone = stripeCaptureStatus === 'success';

        return (
            <div className="min-h-screen bg-reg-page text-reg-text font-sans">
                <Head>
                    <title>{titleText.replace(/<br\s*\/?>/gi, ' ') || 'Heart Gift'}</title>
                </Head>
                <main className="container mx-auto py-8 px-4">
                    <h1 className="text-3xl font-bold mb-8 text-center text-reg-accent">
                        {titleLines.map((line: string, i: number) => (
                            <React.Fragment key={i}>
                                {i > 0 && <br />}
                                {line}
                            </React.Fragment>
                        ))}
                    </h1>

                    {heartGiftTitleText && (
                        <HtmlPrompt
                            html={heartGiftTitleText}
                            className="text-3xl font-bold mb-8 text-center text-reg-accent"
                        />
                    )}

                    {phase === 'stripeCapture' && !heartGiftCaptureDone && (
                        <div className="max-w-xl mx-auto p-6 text-reg-text">
                            <p className="mb-2 font-semibold">
                                {promptLookup(hgContext, 'stripeCaptureLoading') || 'Finalizing your offering…'}
                            </p>
                            <p className="text-sm text-reg-muted">
                                {promptLookup(hgContext, 'stripeCaptureLoadingBody') ||
                                    'Please wait while we finalize your offering.'}
                            </p>
                            {stripeCaptureStatus === 'error' && stripeCaptureError && (
                                <p className="text-sm text-reg-error mt-3">{stripeCaptureError}</p>
                            )}
                        </div>
                    )}

                    {(phase === 'anonymousHeartGift' || heartGiftCaptureDone) && (
                        <HeartGiftAnonymous
                            context={hgContext}
                            servicePid={anonymousHeartGift.servicePid}
                            serviceHash={anonymousHeartGift.serviceHash}
                            eventCode={activeEventCode}
                            subEventKey={anonymousHeartGift.subEventKey}
                            offeringConfig={anonymousHeartGift.offeringConfig}
                            initialCaptureComplete={heartGiftCaptureDone}
                        />
                    )}
                </main>
            </div>
        );
    }

    if (!scriptDef) return null;

    const oathEligibilityOverride =
        data.student?.debug?.registerTest === true && testModeOathEligibility !== 'actual'
            ? (testModeOathEligibility === 'true')
            : undefined;

    const context: ScriptContext = {
        student: data.student,
        event: data.event,
        config: data.event.config,
        prompts: data.prompts,
        pools: data.pools,
        signers: data.signers || {},
        pid: studentPid,
        hash: studentHash,
        onComplete: handleJoinComplete,
        onDebugTableRequest: handleShowDebugTable,
        onLastStepNext: handleLastStepNext,
        checkEligibility: (oathEligibilityOverride === undefined)
            ? undefined
            : (poolName: string, studentData: any, currentAid: string, allPoolsData: any[]) => {
                if (poolName === 'oath') return !!oathEligibilityOverride;
                return checkEligibility(poolName, studentData, currentAid, allPoolsData, data.event);
            },
    };

    const titleText = promptLookup(context, 'title') || data.event.name || '';
    const titleLines = titleText.split(/<br\s*\/?>/i);

    const eventPool = data.event?.config?.pool;
    const checkEligForEvent = context.checkEligibility ?? checkEligibility;
    // Always evaluate the event's configured pool normally. In test mode we only override
    // membership for the pool named 'oath' via context.checkEligibility above.
    const isEligibleForEvent = !eventPool || checkEligForEvent(eventPool, data.student, activeEventCode, data.pools || [], data.event);

    const rawEventImage = data.event?.config?.eventImage ?? context.config?.eventImage;
    const eventImageUrl =
        typeof rawEventImage === 'string' && (rawEventImage.startsWith('http://') || rawEventImage.startsWith('https://'))
            ? rawEventImage
            : null;
    const activeProgram = data.student?.programs?.[activeEventCode] || {};
    const activeOfferingHistory = activeProgram?.offeringHistory || {};
    const offeringPresentationForUi = data.event?.config?.offeringPresentation as string | undefined;
    const isInstallmentsPresentation =
        offeringPresentationForUi === 'installments' || offeringPresentationForUi === 'installmentsTotalOrMore';
    const whichRetreatsConfig = data.event?.config?.whichRetreatsConfig || {};
    const selectedRetreats = Object.entries(activeProgram?.whichRetreats || {})
        .filter(([, selected]) => selected === true)
        .map(([k]) => k);
    const retreatsForInstallmentsDue = applyInstallmentsLimitFeeToSelectedRetreats(
        selectedRetreats,
        activeProgram,
        data.event?.config?.offeringLimitFeeCount,
    );
    const installmentsDueCents = retreatsForInstallmentsDue.reduce((sum: number, retreatKey: string) => {
        const cfg = (whichRetreatsConfig as any)?.[retreatKey];
        const total = Number(cfg?.offeringTotal ?? 0);
        const cash = Number(cfg?.offeringCashTotal ?? 0);
        return sum + Math.max(0, Math.round((total - cash) * 100));
    }, 0);
    const installmentsCashDueCents = retreatsForInstallmentsDue.reduce((sum: number, retreatKey: string) => {
        const cfg = (whichRetreatsConfig as any)?.[retreatKey];
        return sum + Math.max(0, Math.round(Number(cfg?.offeringCashTotal ?? 0) * 100));
    }, 0);
    const offeringsReceivedCents = Object.values(activeOfferingHistory || {}).reduce((sum: number, subEntry: any) => {
        return sum + sumInstallmentPaymentsCents(subEntry?.installments);
    }, 0);
    const installmentsBalanceDueCents = Math.max(0, installmentsDueCents - offeringsReceivedCents);
    const installmentsCurrency = (data.event?.config?.offeringCurrency as string) || 'USD';
    const videoDashboardEvent = isVideoDashboardEvent(data.event);

    const fafInstallTotalsForComplete =
        phase === 'offeringCompleteCold' && isInstallmentsPresentation ? fafAggregatedInstallments : null;
    const offeringsReceivedCentsDisplay =
        fafInstallTotalsForComplete !== null
            ? fafInstallTotalsForComplete.offeringsReceivedCents
            : offeringsReceivedCents;
    const installmentsBalanceDueCentsDisplay =
        fafInstallTotalsForComplete !== null
            ? fafInstallTotalsForComplete.balanceDueCents
            : installmentsBalanceDueCents;
    const installmentsCashDueCentsDisplay =
        fafInstallTotalsForComplete !== null
            ? fafInstallTotalsForComplete.cashDueCents
            : installmentsCashDueCents;

    return (
        <div className="min-h-screen bg-reg-page text-reg-text font-sans">
            <Head>
                <title>{titleText.replace(/<br\s*\/?>/gi, ' ') || 'Registration'}</title>
            </Head>

            <main className="container mx-auto py-8 px-4">
                <h1 className="text-3xl font-bold mb-8 text-center text-reg-accent">
                    {titleLines.map((line: string, i: number) => (
                        <React.Fragment key={i}>
                            {i > 0 && <br />}
                            {line}
                        </React.Fragment>
                    ))}
                </h1>

                {phase === 'testModeConfig' && data && (
                    <div className="max-w-xl mx-auto space-y-6 p-6 rounded-lg border border-reg-border bg-reg-card-muted">
                        <h2 className="text-xl font-semibold text-reg-accent">Registration Test</h2>
                        <div>
                            <p className="text-reg-muted mb-2">Choose a theme for the registration flow:</p>
                            <div className="flex flex-wrap gap-3">
                                {THEMES.map((t) => (
                                    <label
                                        key={t.id}
                                        className={`flex flex-col p-3 rounded-lg border-2 cursor-pointer transition-colors ${
                                            theme === t.id
                                                ? 'border-reg-accent bg-reg-card'
                                                : 'border-reg-border bg-reg-card-muted hover:border-reg-border-light'
                                        }`}
                                    >
                                        <input
                                            type="radio"
                                            name="theme"
                                            value={t.id}
                                            checked={theme === t.id}
                                            onChange={() => setTheme(t.id)}
                                            className="sr-only"
                                        />
                                        <span className="font-medium text-reg-text">{t.label}</span>
                                        <span className="text-sm text-reg-muted">{t.subtitle}</span>
                                    </label>
                                ))}
                            </div>
                            <p className="text-reg-muted text-sm mt-2">
                                Light uses a cool grey page and bright white cards; Meadow uses a warm parchment background and a deeper teal-green accent for a softer, more natural look.
                            </p>
                        </div>
                        <p className="text-reg-muted">
                            The data this test is using comes from student{' '}
                            <span className="font-medium text-reg-text">
                                {[data.student?.first, data.student?.last].filter(Boolean).join(' ') || '(no name)'}
                            </span>
                            .
                        </p>
                        <div className="space-y-4">
                            <label className="flex items-start gap-3 text-reg-muted">
                                <input
                                    type="checkbox"
                                    checked={testModeClearStudent}
                                    onChange={(e) => {
                                        setTestModeClearStudent(e.target.checked);
                                        if (e.target.checked) {
                                            setTestModeClearStudentKeepPrograms(false);
                                            setTestModeClearOfferingHistoryOnly(false);
                                        }
                                    }}
                                    className="mt-1 rounded text-reg-accent"
                                />
                                <span>Clear ALL student data to impersonate a first encounter student.</span>
                            </label>
                            <label className="flex items-start gap-3 text-reg-muted">
                                <input
                                    type="checkbox"
                                    checked={testModeClearStudentKeepPrograms}
                                    onChange={(e) => {
                                        setTestModeClearStudentKeepPrograms(e.target.checked);
                                        if (e.target.checked) {
                                            setTestModeClearStudent(false);
                                            setTestModeClearOfferingHistoryOnly(false);
                                        }
                                    }}
                                    className="mt-1 rounded text-reg-accent"
                                />
                                <span>Clear student data, but leave event attendance history.</span>
                            </label>
                            <label className="flex items-start gap-3 text-reg-muted">
                                <input
                                    type="checkbox"
                                    checked={testModeClearOfferingHistoryOnly}
                                    onChange={(e) => {
                                        setTestModeClearOfferingHistoryOnly(e.target.checked);
                                        if (e.target.checked) {
                                            setTestModeClearStudent(false);
                                            setTestModeClearStudentKeepPrograms(false);
                                        }
                                    }}
                                    className="mt-1 rounded text-reg-accent"
                                />
                                <span>Clear offeringHistory only for this event and current student.</span>
                            </label>
                            <div>
                                <p className="text-reg-muted mb-2">Test student&apos;s eligibility in the &apos;oath&apos; pool (override for this run):</p>
                                <div className="flex flex-wrap gap-4">
                                    <label className="flex items-center gap-2 text-reg-muted">
                                        <input
                                            type="radio"
                                            name="oathEligibility"
                                            checked={testModeOathEligibility === 'actual'}
                                            onChange={() => setTestModeOathEligibility('actual')}
                                            className="text-reg-accent"
                                        />
                                        Use actual
                                    </label>
                                    <label className="flex items-center gap-2 text-reg-muted">
                                        <input
                                            type="radio"
                                            name="oathEligibility"
                                            checked={testModeOathEligibility === 'false'}
                                            onChange={() => setTestModeOathEligibility('false')}
                                            className="text-reg-accent"
                                        />
                                        Override: false
                                    </label>
                                    <label className="flex items-center gap-2 text-reg-muted">
                                        <input
                                            type="radio"
                                            name="oathEligibility"
                                            checked={testModeOathEligibility === 'true'}
                                            onChange={() => setTestModeOathEligibility('true')}
                                            className="text-reg-accent"
                                        />
                                        Override: true
                                    </label>
                                </div>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={handleTestModeConfigContinue}
                            className="px-4 py-2 rounded bg-reg-accent-button text-reg-accent-button-text hover:bg-reg-accent-button-hover"
                        >
                            Start Registration Test
                        </button>
                    </div>
                )}

                {phase === 'applicationPeriodClosed' && (
                    <div className="max-w-xl mx-auto p-6 rounded-lg border border-reg-border bg-reg-card-muted">
                        <HtmlPrompt
                            html={promptLookup(context, 'applicationPeriodClosed') || ''}
                            className="text-reg-text"
                        />
                    </div>
                )}

                {phase === 'noVideosAvailable' && (
                    <div className="max-w-xl mx-auto p-6 rounded-lg border border-reg-border bg-reg-card-muted">
                        <HtmlPrompt
                            html={promptLookup(context, 'noVideosAvailable') || ''}
                            className="text-reg-text"
                        />
                    </div>
                )}

                {phase === 'join' && !isEligibleForEvent && (
                    <div className="max-w-xl mx-auto p-6 rounded-lg border border-reg-border bg-reg-card-muted">
                        <h2 className="text-xl font-semibold text-reg-accent">
                            {promptLookup(context, 'notEligible') || 'Not eligible'}
                        </h2>
                    </div>
                )}
                {phase === 'join' && isEligibleForEvent && (
                    <ScriptEngine
                        definition={scriptDef}
                        context={context}
                        onChange={handleScriptChange}
                        onComplete={handleJoinComplete}
                    />
                )}

                {(phase === 'acceptanceThankYouWarm' || phase === 'acceptanceThankYouCold' || phase === 'offeringCompleteCold') && (
                    <div className="max-w-2xl mx-auto rounded-lg shadow-xl border border-reg-border overflow-hidden bg-reg-panel text-reg-text">
                        {eventImageUrl && (
                            <img
                                src={eventImageUrl}
                                alt={data.event?.name ? `Event: ${data.event.name}` : 'Event'}
                                className="w-full h-auto block"
                            />
                        )}
                        <div className="p-6">
                            <div className="text-reg-text">
                                {(() => {
                                    const key =
                                        phase === 'offeringCompleteCold'
                                            ? (
                                                videoDashboardEvent
                                                    ? 'offeringCompleteVideoDashboard'
                                                    : (
                                                        isInstallmentsPresentation && installmentsBalanceDueCentsDisplay > 0
                                                            ? (offeringCompleteVariant === 'warm' ? 'offeringCompleteWarmPartial' : 'offeringCompleteCold')
                                                            : (offeringCompleteVariant === 'warm' ? 'offeringCompleteWarm' : 'offeringCompleteCold')
                                                    )
                                            )
                                            : phase === 'acceptanceThankYouWarm'
                                                ? 'applyThankYouWarm'
                                                : 'applyThankYouCold';
                                    let html = promptLookup(context, key) || '';
                                    const title = promptLookup(context, 'title') || '';
                                    const coordEmail =
                                        context.event?.config?.coordEmailAmericas ??
                                        context.event?.config?.coordEmailEurope ??
                                        '';
                                    html = html.replace(/\|\|title\|\|/g, title);
                                    html = html.replace(/\|\|coord-email\|\|/g, coordEmail);
                                    // arg2: cash balance owed on site, summed across the registrant and
                                    // joined FAF, matching the totals shown below this card.
                                    if (isInstallmentsPresentation) {
                                        html = html.replace(
                                            /\|\|arg2\|\|/g,
                                            formatPlainAmount(installmentsCashDueCentsDisplay),
                                        );
                                    }
                                    return <span dangerouslySetInnerHTML={{ __html: html }} />;
                                })()}
                            </div>
                            {phase === 'offeringCompleteCold' && isInstallmentsPresentation && (
                                <div className="mt-4 pt-4 border-t border-reg-border space-y-2">
                                    {offeringsReceivedCentsDisplay > 0 && (
                                        <div className="flex items-center justify-between">
                                            <p className="text-sm text-reg-text">{promptLookup(context, 'offeringsReceived') || 'Offerings Received:'}</p>
                                            <p className="text-sm font-semibold tabular-nums">{formatAmount(offeringsReceivedCentsDisplay, installmentsCurrency)}</p>
                                        </div>
                                    )}
                                    <div className="flex items-center justify-between">
                                        <p className="text-sm text-reg-text">{promptLookup(context, 'balanceDue') || 'Balance Due:'}</p>
                                        <p className="text-sm font-semibold tabular-nums">{formatAmount(installmentsBalanceDueCentsDisplay, installmentsCurrency)}</p>
                                    </div>
                                </div>
                            )}
                            {data?.student?.debug?.registerTest === true && (
                                <div className="mt-6">
                                    <button
                                        type="button"
                                        onClick={() => setPhase('debugTable')}
                                        className="px-4 py-2 rounded bg-reg-accent-button text-reg-accent-button-text hover:bg-reg-accent-button-hover"
                                    >
                                        Test Mode Summary
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {phase === 'offer' && (
                    <Offer
                        context={context}
                        onComplete={async () => {
                          await refetchStudent();
                          setOfferingCompleteVariant('warm');
                          setPhase('offeringCompleteCold');
                        }}
                      />
                )}

                {phase === 'stripeCapture' && (
                    <div className="max-w-xl mx-auto p-6 text-reg-text">
                        <p className="mb-2 font-semibold">
                            {promptLookup(context, 'stripeCaptureLoading') || 'Finalizing your offering…'}
                        </p>
                        <p className="text-sm text-reg-muted">
                            {promptLookup(context, 'stripeCaptureLoadingBody') ||
                                'Please wait while we finalize your offering. You can refresh this page if it takes too long.'}
                        </p>
                        {stripeCaptureStatus === 'error' && stripeCaptureError && (
                            <div className="mt-3">
                                {promptLookup(context, 'stripeCaptureErrorIntro') && (
                                    <p className="text-sm text-reg-error mb-1">
                                        {promptLookup(context, 'stripeCaptureErrorIntro')}
                                    </p>
                                )}
                                <p className="text-sm text-reg-error">{stripeCaptureError}</p>
                            </div>
                        )}
                    </div>
                )}

                {phase === 'debugTable' && scriptDef && data && (
                    <div className="max-w-4xl mx-auto">
                        <h2 className="text-xl font-semibold mb-4 text-reg-accent">Test Mode - Data not saved.</h2>
                        <div className="overflow-x-auto rounded border border-reg-border">
                            <table className="w-full border-collapse text-left">
                                <thead>
                                    <tr className="border-b border-reg-border-light bg-reg-card">
                                        <th className="px-4 py-3 text-reg-accent font-medium">Script step</th>
                                        <th className="px-4 py-3 text-reg-accent font-medium">Data will be stored to</th>
                                        <th className="px-4 py-3 text-reg-accent font-medium">Value</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {[...scriptDef.steps, { id: 'save' }].flatMap((step) =>
                                        getStepStorageRows(step.id, activeEventCode).map((row, i) => (
                                            <tr key={`${step.id}-${i}`} className="border-b border-reg-border">
                                                <td className="px-4 py-2 text-reg-text">{row.scriptStep}</td>
                                                <td className="px-4 py-2 text-reg-muted font-mono text-sm">{row.displayPath}</td>
                                                <td className="px-4 py-2 text-reg-muted font-mono text-sm max-w-xs truncate" title={formatDisplayValue(getValue(data.student, row.storagePath))}>
                                                    {formatDisplayValue(getValue(data.student, row.storagePath))}
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                        <div className="mt-6">
                            <button
                                type="button"
                                onClick={() => window.location.reload()}
                                className="px-4 py-2 rounded bg-reg-accent-button text-reg-accent-button-text hover:bg-reg-accent-button-hover"
                            >
                                Test Again
                            </button>
                        </div>
                    </div>
                )}
            </main>
        </div>
    );
}
