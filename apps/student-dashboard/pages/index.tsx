import React, { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import { createPortal } from 'react-dom';
import ReactSrcDocIframe from 'react-srcdoc-iframe';
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faGlobe, faPlus, faMinus, faTimes, faPlusCircle, faMinusCircle, faUser, faCheck, faXmark } from "@fortawesome/free-solid-svg-icons";
import Pusher from 'pusher-js';
import { toast } from 'react-toastify';

// Import shared components and functions
import {
    TopNavBar,
    BottomNavBar,
    ColoredLine,
    ThickColoredLine,
    setPrompts,
    setStudent,
    setEvent,
    promptLookup,
    promptLookupAIDSpecific,
    promptLookupHTML,
    promptLookupHTMLAIDSpecific,
    promptLookupDescription,
    promptLookupHTMLWithArgs,
    promptLookupHTMLWithArgsAIDSpecific,
    dbgout,
    checkEligibility,
    subeventHasOfferingActivity,
    orderVideoEntriesByRetreat,
    LanguageProvider,
    useLanguage,
    // New cache system imports
    setPromptCache,
    setTier1Loaded,
    setCurrentLanguage,
    promptLookupCache,
    promptLookupCacheAIDSpecific,
    promptLookupHTMLCache,
    promptLookupHTMLCacheAIDSpecific,
    promptLookupHTMLWithArgsCache,
    promptLookupHTMLWithArgsCacheAIDSpecific,
    processPromptCacheResults
} from 'sharedFrontend';

// Import API actions
import { applyEmailConditionals } from '../components/emailConditionals';
import { findZoomLinkInEmailHtml, rewriteRegistrationLinks } from '../components/emailLinks';
import { api, getAllTableItems, getAllTableItemsFiltered, getTableItem, updateTableItem, queryGetTableItems, authGetRegistrationLink } from 'sharedFrontend';

// Import MantraCount component
import MantraCount from '../components/MantraCount';
import EmbeddedVideo from '../components/EmbeddedVideo';
import EmbeddedAudio from '../components/EmbeddedAudio';

const EmbeddedPdfViewer = dynamic(() => import('../components/EmbeddedPdfViewer'), {
    ssr: false,
});

// Global variables
let events: any[] = [];
let pools: any[] = [];
let eventList: any[] = [];
let liturgyList: any[] = [];
let videoList: any[] = [];
let videoListByYear: { [key: string]: any[] } = {};
let audioList: any[] = [];
let audioListByYear: { [key: string]: any[] } = {};
let showcaseMasterList: any[] = [];
let mantraList: any[] = [];
let scheduleList: any[] = [];
let displayControl: { [key: string]: boolean } = {
    'control': true,
    'event': false,
    'liturgy': false,
    'video': false,
    'audio': false,
    'mantra': false,
    'schedule2027': false
};
/**
 * Teaching schedule sections, shown top to bottom. When two years overlap, list both here
 * until the last event of the older year completes; then delete that year's entry (and its
 * displayControl key above) and only the newer schedule remains.
 */
const SCHEDULES = [
    { control: 'schedule2027', titlePrompt: 'controlTitleSchedule2027', contentPrompt: 'schedule2027' },
];
/**
 * Control rows are section headers and the year/showcase sub-headers beneath them. They
 * carry no parentEvent/subEvent, so they must never fall through to the offering and
 * media logic that dereferences those. SUB_CONTROL_TAGS are the indented year headers.
 */
const CONTROL_TAGS = new Set(['control', 'control-video', 'control-audio']);
const SUB_CONTROL_TAGS = new Set(['control-video', 'control-audio']);
/**
 * Years whose Video and Audio Recording Library sub-sections are always listed, even
 * before any recording exists for them (the sub-section is then simply empty). Add the
 * coming year here ahead of its first event, along with its controlTitleVideos<year> and
 * controlTitleAudio<year> prompts; once a year has recordings it no longer needs listing.
 */
const ALWAYS_LISTED_MEDIA_YEARS = ['2027'];
let displayVideoControl: { [key: string]: boolean } = {};
let displayAudioControl: { [key: string]: boolean } = {};
let pusherChannels: any = false;
let pusherChannel: any = false;

/**
 * TEMPORARY: when false, tier 1/2 prompt loads read the full `prompts` table once per
 * session (per pid/hash) instead of `sd-prompts-cache`. Set back to true to restore
 * cached Dynamo reads after comparing load/UX cost.
 */
const USE_SD_PROMPTS_CACHE = true;

let _sourcePromptsCacheKey: string | null = null;
let _sourcePromptsNested: Record<string, Record<string, Record<string, string>>> | null = null;

function sourcePromptRowsToNested(rows: any[]): Record<string, Record<string, Record<string, string>>> {
    const out: Record<string, Record<string, Record<string, string>>> = {};
    if (!Array.isArray(rows)) {
        return out;
    }
    for (const row of rows) {
        const language = row.language;
        const text = row.text;
        const aid = row.aid ?? '';
        const promptField = String(row.prompt ?? '');
        if (!language || typeof text !== 'string' || !promptField) {
            continue;
        }

        let eventCode: string;
        let promptName: string;

        if (aid === 'descriptions') {
            eventCode = 'descriptions';
            promptName = promptField;
        } else {
            const dash = promptField.indexOf('-');
            if (dash === -1) {
                eventCode = 'default';
                promptName = promptField;
            } else {
                eventCode = promptField.slice(0, dash);
                promptName = promptField.slice(dash + 1);
            }
            if (aid === 'default' || (aid === 'dashboard' && eventCode === 'default')) {
                eventCode = 'dashboard';
            }
        }

        if (!out[eventCode]) {
            out[eventCode] = {};
        }
        if (!out[eventCode][promptName]) {
            out[eventCode][promptName] = {};
        }
        out[eventCode][promptName][language] = text;
    }
    return out;
}

function extractNestedForEventsAndLanguage(
    full: Record<string, Record<string, Record<string, string>>>,
    eventCodes: string[],
    language: string,
): Record<string, Record<string, Record<string, string>>> {
    const result: Record<string, Record<string, Record<string, string>>> = {};
    for (const ec of eventCodes) {
        const block = full[ec];
        if (!block) {
            continue;
        }
        result[ec] = {};
        for (const [promptName, langs] of Object.entries(block)) {
            const t = langs[language];
            if (typeof t === 'string') {
                result[ec][promptName] = { [language]: t };
            }
        }
    }
    return result;
}

async function getSourcePromptsNestedRecord(
    pid: string,
    hash: string | string[] | undefined,
): Promise<{ data: Record<string, Record<string, Record<string, string>>>; error?: string }> {
    const key = `${pid}::${String(hash ?? '')}`;
    if (_sourcePromptsCacheKey === key && _sourcePromptsNested) {
        return { data: _sourcePromptsNested };
    }
    try {
        const rows = await getAllTableItems('prompts', pid, hash as string);
        if (rows && typeof rows === 'object' && 'redirected' in rows) {
            return { data: {}, error: 'Authentication required' };
        }
        if (!Array.isArray(rows)) {
            return { data: {}, error: 'Unexpected prompts response' };
        }
        _sourcePromptsCacheKey = key;
        _sourcePromptsNested = sourcePromptRowsToNested(rows);
        return { data: _sourcePromptsNested };
    } catch (e) {
        return { data: {}, error: e instanceof Error ? e.message : 'Unknown error loading prompts' };
    }
}

async function fetchTier1PromptsFromSource(
    pid: string,
    hash: string | string[] | undefined,
    language: string,
): Promise<{ data: Record<string, Record<string, Record<string, string>>>; error?: string }> {
    const r = await getSourcePromptsNestedRecord(pid, hash);
    if (r.error) {
        return { data: {}, error: r.error };
    }
    return { data: extractNestedForEventsAndLanguage(r.data, ['dashboard', 'descriptions'], language) };
}

async function fetchTier2PromptsFromSource(
    pid: string,
    hash: string | string[] | undefined,
    eventCodesCsv: string,
    language: string,
): Promise<{ data: Record<string, Record<string, Record<string, string>>>; error?: string }> {
    const codes = eventCodesCsv.split(',').map((s) => s.trim()).filter(Boolean);
    const r = await getSourcePromptsNestedRecord(pid, hash);
    if (r.error) {
        return { data: {}, error: r.error };
    }
    return { data: extractNestedForEventsAndLanguage(r.data, codes, language) };
}

// Event object
export let event = { aid: 'dashboard' };

// Student object
export let student: any = {};

const IFrame = ({ children, ...props }: any) => {
    const [contentRef, setContentRef] = useState<HTMLIFrameElement | null>(null);
    const mountNode = contentRef?.contentWindow?.document?.body;

    return (
        <iframe {...props} ref={setContentRef}>
            {mountNode && createPortal(children, mountNode)}
        </iframe>
    );
};

const HomeContent = () => {
    const [loaded, setLoaded] = useState(false);
    const [loadStatus, setLoadStatus] = useState("Loading...");
    const [name, setName] = useState("Unknown");
    const [displayPid, setDisplayPid] = useState("Unknown");
    const [email, setEMail] = useState("Unknown");
    // Zoom links found in registered-student emails, keyed by `${aid}#${subEventName}`
    const [emailZoomLinks, setEmailZoomLinks] = useState<Record<string, string>>({});
    const [kmStatus, setKMStatus] = useState(false);
    const [kmCache, setKMCache] = useState(null);
    const [value, setValue] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [showMantraCount, setShowMantraCount] = useState(false);
    const [showMantraControl, setShowMantraControl] = useState(false);
    const [tier2PromptsLoaded, setTier2PromptsLoaded] = useState(false);
    const [tier1Loaded, setTier1Loaded] = useState(false);
    const [lastLanguage, setLastLanguage] = useState<string>('');
    const router = useRouter();
    const { pid, language, showcase, hash } = router.query;
    const REGCOMPLETE_WEBHOOK_CHANNEL = 'regcomplete';
    const { initializeLanguage, currentLanguage, setLanguage: originalSetLanguage } = useLanguage();

    event.aid = 'dashboard';

    // Registration link v2 support (server-side hashed link generation)
    const [regLinkV2ByAid, setRegLinkV2ByAid] = useState<Record<string, string>>({});
    const regLinkV2InFlight = useRef<Set<string>>(new Set());

    const appendCallbackParam = useCallback((link: string) => {
        if (!link) return link;
        const separator = link.includes('?') ? '&' : '?';
        return `${link}${separator}callback=${encodeURIComponent(REGCOMPLETE_WEBHOOK_CHANNEL)}`;
    }, [REGCOMPLETE_WEBHOOK_CHANNEL]);

    const ensureRegLinkV2 = useCallback(async (eventAid: string) => {
        if (!pid || !hash) return;
        if (regLinkV2ByAid[eventAid]) return;
        if (regLinkV2InFlight.current.has(eventAid)) return;

        regLinkV2InFlight.current.add(eventAid);
        try {
            const linkOrRedirect = await authGetRegistrationLink(
                pid as string,
                hash as string,
                pid as string,
                eventAid
            );
            if (linkOrRedirect && typeof linkOrRedirect === 'object' && 'redirected' in linkOrRedirect) {
                return;
            }
            const link = appendCallbackParam(String(linkOrRedirect || ''));
            if (!link) return;
            setRegLinkV2ByAid((prev) => (prev[eventAid] ? prev : { ...prev, [eventAid]: link }));
        } catch (e) {
            console.warn('Failed to fetch v2 registration link:', eventAid, e);
        } finally {
            regLinkV2InFlight.current.delete(eventAid);
        }
    }, [pid, hash, regLinkV2ByAid, appendCallbackParam]);

    // Function declarations for prompt reloading
    async function reloadPromptsForLanguage(language: string) {

        let promptsAccumuator: Record<string, Record<string, Record<string, string>>> = {};

        setLoaded(false);
        setTier2PromptsLoaded(false);
        setTier1Loaded(false);
        setPrompts({});

        // Load Tier 1 prompts for new language
        const tier1Response = await fetchTier1Prompts(language);
        if (!tier1Response.error) {
            promptsAccumuator = tier1Response.data;
        } else {
            console.error('Failed to reload tier 1 prompts:', tier1Response.error);
            // Initialize accumulator as empty object if load failed
            if (!promptsAccumuator) {
                promptsAccumuator = {};
            }
        }

        // Always load English as fallback if language is not English
        if (language !== 'English') {
            const englishTier1Response = await fetchTier1Prompts('English');
            if (!englishTier1Response.error && englishTier1Response.data) {
                // Deep merge English prompts into accumulator
                for (const [eventCode, promptNames] of Object.entries(englishTier1Response.data)) {
                    if (!promptsAccumuator[eventCode]) {
                        promptsAccumuator[eventCode] = {};
                    }
                    for (const [promptName, languages] of Object.entries(promptNames)) {
                        if (languages && typeof languages === 'object') {
                            if (!promptsAccumuator[eventCode][promptName]) {
                                promptsAccumuator[eventCode][promptName] = {};
                            }
                            // Merge English prompts, but don't overwrite existing language prompts
                            // This ensures English is available even if the selected language prompts don't exist
                            promptsAccumuator[eventCode][promptName] = {
                                ...promptsAccumuator[eventCode][promptName],
                                ...languages
                            };
                        }
                    }
                }
                // Debug: Log if videoLanguageNotAvailable was loaded
                if (promptsAccumuator['dashboard']?.['videoLanguageNotAvailable']?.['English']) {
                    console.log('English videoLanguageNotAvailable prompt loaded successfully');
                } else {
                    console.warn('English videoLanguageNotAvailable prompt NOT found in loaded prompts');
                    // Debug: Show what dashboard prompts were actually loaded
                    if (promptsAccumuator['dashboard']) {
                        console.log('Available dashboard prompts:', Object.keys(promptsAccumuator['dashboard']));
                    } else {
                        console.warn('No dashboard prompts loaded at all');
                    }
                }
            } else {
                console.warn('Failed to load English fallback tier 1 prompts:', englishTier1Response.error || 'No data returned');
            }
        }

        setPrompts(promptsAccumuator);
        setTier1Loaded(true);
        await loadTier2PromptsForLanguage(language, promptsAccumuator);
        setLoaded(true);
    }

    async function loadTier2PromptsForLanguage(language: string, promptsAccumuator: Record<string, Record<string, Record<string, string>>>) {
        try {
            // Collect all event codes from eligible events
            const eventCodes: string[] = [];
            for (const parentEvent of events) {
                if (typeof parentEvent.subEvents !== 'undefined' &&
                    checkEligibility(parentEvent.config.pool, student, parentEvent.aid, pools, parentEvent)) {
                    eventCodes.push(parentEvent.aid);
                }
            }

            if (eventCodes.length > 0) {
                const eventCodesString = eventCodes.join(',');

                const tier2Response = await fetchTier2Prompts(eventCodesString, language);
                if (!tier2Response.error) {
                    const currentPrompts = promptsAccumuator || {};

                    // Deep merge tier 2 prompts with existing prompts
                    const combinedPrompts = { ...currentPrompts };
                    for (const [eventCode, promptNames] of Object.entries(tier2Response.data)) {
                        if (!combinedPrompts[eventCode]) {
                            combinedPrompts[eventCode] = {};
                        }
                        for (const [promptName, languages] of Object.entries(promptNames)) {
                            if (!combinedPrompts[eventCode][promptName]) {
                                combinedPrompts[eventCode][promptName] = {};
                            }
                            // Merge languages, tier 2 takes precedence for overlapping languages
                            combinedPrompts[eventCode][promptName] = {
                                ...combinedPrompts[eventCode][promptName],
                                ...languages
                            };
                        }
                    }

                    // Always load English tier 2 prompts as fallback if language is not English
                    let englishTier2Response: any = null;
                    if (language !== 'English') {
                        englishTier2Response = await fetchTier2Prompts(eventCodesString, 'English');
                        if (!englishTier2Response.error && englishTier2Response.data) {
                            // Deep merge English tier 2 prompts, but don't overwrite existing language prompts
                            for (const [eventCode, promptNames] of Object.entries(englishTier2Response.data)) {
                                if (!combinedPrompts[eventCode]) {
                                    combinedPrompts[eventCode] = {};
                                }
                                if (promptNames && typeof promptNames === 'object') {
                                    for (const [promptName, languages] of Object.entries(promptNames as Record<string, any>)) {
                                        if (languages && typeof languages === 'object') {
                                            if (!combinedPrompts[eventCode][promptName]) {
                                                combinedPrompts[eventCode][promptName] = {};
                                            }
                                            // Merge English prompts, but don't overwrite existing language prompts
                                            combinedPrompts[eventCode][promptName] = {
                                                ...combinedPrompts[eventCode][promptName],
                                                ...languages
                                            };
                                        }
                                    }
                                }
                            }
                        }
                    }

                    setPrompts(combinedPrompts);
                    // Debug: Verify English videoLanguageNotAvailable is still present after tier 2 merge
                    if (combinedPrompts['dashboard']?.['videoLanguageNotAvailable']?.['English']) {
                        console.log('English videoLanguageNotAvailable prompt preserved after tier 2 merge');
                    } else {
                        console.warn('English videoLanguageNotAvailable prompt MISSING after tier 2 merge');
                        // Debug: Check if English tier 2 had it
                        if (englishTier2Response && !englishTier2Response.error && englishTier2Response.data && englishTier2Response.data['dashboard']?.['videoLanguageNotAvailable']?.['English']) {
                            console.log('English tier 2 HAS videoLanguageNotAvailable, but it was lost in merge');
                        } else {
                            console.warn('English tier 2 also does NOT have videoLanguageNotAvailable');
                        }
                    }
                    setTier2PromptsLoaded(true);
                } else {
                    console.warn('Failed to reload tier 2 prompts:', tier2Response.error);
                }
            }
        } catch (error) {
            console.warn('Error reloading tier 2 prompts:', error);
        }
    }

    // API functions using standardized table operations
    async function fetchTier1Prompts(language: string) {
        if (!USE_SD_PROMPTS_CACHE) {
            return fetchTier1PromptsFromSource(pid as string, hash, language);
        }
        try {
            const promptKey = `1#${language}#`;
            const results = await queryGetTableItems('sd-prompts-cache', 'dashboard', promptKey, pid as string, hash as string);

            // Check if we got a redirected response
            if (results && 'redirected' in results) {
                console.log('Tier 1 prompts fetch redirected - authentication required');
                return { data: {}, error: 'Authentication required' };
            }

            // Process the results
            const processedResults = processPromptCacheResults(results);
            return { data: processedResults };
        } catch (error) {
            console.error('Error fetching tier 1 prompts:', error);
            return { data: {}, error: error instanceof Error ? error.message : 'Unknown error fetching tier 1 prompts' };
        }
    }

    async function fetchTier2Prompts(eventCodes: string, language: string) {
        if (!USE_SD_PROMPTS_CACHE) {
            return fetchTier2PromptsFromSource(pid as string, hash, eventCodes, language);
        }
        try {
            const promptKey = `2#${language}#`;
            const results = await queryGetTableItems('sd-prompts-cache', eventCodes, promptKey, pid as string, hash as string);

            // Check if we got a redirected response
            if (results && 'redirected' in results) {
                console.log('Tier 2 prompts fetch redirected - authentication required');
                return { data: {}, error: 'Authentication required' };
            }

            // Process the results and merge with existing cache
            const processedResults = processPromptCacheResults(results);
            return { data: processedResults };
        } catch (error) {
            console.error('Error fetching tier 2 prompts:', error);
            return { data: {}, error: error instanceof Error ? error.message : 'Unknown error fetching tier 2 prompts' };
        }
    }

    // Update media list when tier 2 prompts are loaded
    useEffect(() => {
        if (tier2PromptsLoaded) {
            updateMediaList();
            // updateMediaList() mutates module-level lists; force a render so UI reflects new prompt text
            setValue((v) => v + 1);
        }
    }, [tier2PromptsLoaded]);

    // Watch for language changes and trigger prompt reload
    useEffect(() => {
        if (currentLanguage && lastLanguage && currentLanguage !== lastLanguage && tier1Loaded) {
            reloadPromptsForLanguage(currentLanguage);
            setLastLanguage(currentLanguage);
        } else if (currentLanguage && !lastLanguage) {
            setLastLanguage(currentLanguage);
        }
    }, [currentLanguage, lastLanguage, tier1Loaded]);

    useEffect(() => {
        if (!router.isReady) return;

        // API functions using standardized table operations
        const fetchTier1Prompts = async (language: string) => {
            if (!USE_SD_PROMPTS_CACHE) {
                return fetchTier1PromptsFromSource(pid as string, hash, language);
            }
            try {
                const promptKey = `1#${language}#`;
                const results = await queryGetTableItems('sd-prompts-cache', 'dashboard', promptKey, pid as string, hash as string);

                // Check if we got a redirected response
                if (results && 'redirected' in results) {
                    console.log('Tier 1 prompts fetch redirected - authentication required');
                    return { data: {}, error: 'Authentication required' };
                }

                // Process the results
                const processedResults = processPromptCacheResults(results);
                return { data: processedResults };
            } catch (error) {
                console.error('Error fetching tier 1 prompts:', error);
                return { data: {}, error: error instanceof Error ? error.message : 'Unknown error fetching tier 1 prompts' };
            }
        };

        const fetchTier2Prompts = async (eventCodes: string, language: string) => {
            if (!USE_SD_PROMPTS_CACHE) {
                return fetchTier2PromptsFromSource(pid as string, hash, eventCodes, language);
            }
            try {
                const promptKey = `2#${language}#`;
                const results = await queryGetTableItems('sd-prompts-cache', eventCodes, promptKey, pid as string, hash as string);

                // Check if we got a redirected response
                if (results && 'redirected' in results) {
                    console.log('Tier 2 prompts fetch redirected - authentication required');
                    return { data: {}, error: 'Authentication required' };
                }

                // Process the results and merge with existing cache
                const processedResults = processPromptCacheResults(results);
                return { data: processedResults };
            } catch (error) {
                console.error('Error fetching tier 2 prompts:', error);
                return { data: {}, error: error instanceof Error ? error.message : 'Unknown error fetching tier 2 prompts' };
            }
        };

        const fetchPools = async () => {
            try {
                const pools = await getAllTableItems('pools', pid as string, hash as string);

                // Check if we got a redirected response
                if (pools && 'redirected' in pools) {
                    console.log('Pools fetch redirected - authentication required');
                    return { data: [], error: 'Authentication required' };
                }

                return { data: pools };
            } catch (error) {
                console.error('Error fetching pools:', error);
                return { data: [], error: error instanceof Error ? error.message : 'Unknown error fetching pools' };
            }
        };

        const fetchConfig = async (configName: string) => {
            try {
                const config = await getTableItem('config', configName, pid as string, hash as string);

                if (config && 'redirected' in config) {
                    console.log(`Config fetch redirected for ${configName} - authentication required`);
                    return null;
                }

                return config;
            } catch (error) {
                console.error('Error fetching config:', error);
                return null;
            }
        };

        const fetchEvents = async () => {
            try {
                const events = await getAllTableItems('events', pid as string, hash as string);

                // Check if we got a redirected response
                if (events && 'redirected' in events) {
                    console.log('Events fetch redirected - authentication required');
                    return { data: [], error: 'Authentication required' };
                }

                return { data: events };
            } catch (error) {
                console.error('Error fetching events:', error);
                return { data: [], error: error instanceof Error ? error.message : 'Unknown error fetching events' };
            }
        };

        const fetchParticipant = async (pid: string) => {
            try {
                const participant = await getTableItem('students', pid, pid, hash as string);

                // Check if we got a redirected response
                if (participant && 'redirected' in participant) {
                    console.log('Participant fetch redirected - authentication required');
                    return { data: { err: 'Authentication required' } };
                }

                return { data: participant };
            } catch (error) {
                console.error('Error fetching participant:', error);
                return { data: { err: error instanceof Error ? error.message : 'Failed to fetch participant' } };
            }
        };

        const updateStudentEventField = async (studentId: string, fieldName: string, fieldValue: any) => {
            if (!event || !event.aid) {
                console.error('No current event selected');
                return false;
            }
            const eventFieldName = `programs.${event.aid}.${fieldName}`;
            try {
                const result = await updateTableItem('students', studentId, eventFieldName, fieldValue, pid as string, hash as string);

                // Check if we got a redirected response
                if (result && 'redirected' in result) {
                    console.log('Student event field update redirected - authentication required');
                    return false;
                }
                return true;
            } catch (error) {
                console.error('Error updating student event field:', error);
                return false;
            }
        };

        // Initialize data loading
        const initializeData = async () => {

            let promptsAccumuator: Record<string, Record<string, Record<string, string>>> = {};

            try {
                // Set language preference
                if (typeof language !== 'undefined') {
                    student.writtenLangPref = language;
                }

                // Initialize language from student preference or default
                const currentLanguage = student.writtenLangPref || 'English';
                setCurrentLanguage(currentLanguage);

                // Load tier 1 prompts first (dashboard prompts in current language)
                const tier1Response = await fetchTier1Prompts(currentLanguage);
                if (tier1Response.error) {
                    console.error('Error fetching tier 1 prompts:', tier1Response.error);
                    setError("TIER 1 PROMPTS FETCH ERROR: " + tier1Response.error);
                    setLoadStatus("Error loading data. Please check your authentication.");
                    return;
                }

                promptsAccumuator = tier1Response.data;

                // Always load English as fallback if language is not English
                if (currentLanguage !== 'English') {
                    const englishTier1Response = await fetchTier1Prompts('English');
                    if (!englishTier1Response.error) {
                        // Deep merge English prompts into accumulator
                        for (const [eventCode, promptNames] of Object.entries(englishTier1Response.data)) {
                            if (!promptsAccumuator[eventCode]) {
                                promptsAccumuator[eventCode] = {};
                            }
                            for (const [promptName, languages] of Object.entries(promptNames)) {
                                if (languages && typeof languages === 'object') {
                                    if (!promptsAccumuator[eventCode][promptName]) {
                                        promptsAccumuator[eventCode][promptName] = {};
                                    }
                                    // Merge English prompts, but don't overwrite existing language prompts
                                    // This ensures English is available even if the selected language prompts don't exist
                                    promptsAccumuator[eventCode][promptName] = {
                                        ...promptsAccumuator[eventCode][promptName],
                                        ...languages
                                    };
                                }
                            }
                        }
                    } else {
                        console.warn('Failed to load English fallback tier 1 prompts:', englishTier1Response.error);
                    }
                }

                setPrompts(promptsAccumuator);
                setTier1Loaded(true);

                // Set language preference
                if (typeof language !== 'undefined') {
                    student.writtenLangPref = language;
                }

                // Get pools
                const poolsResponse = await fetchPools();
                if (poolsResponse.error) {
                    console.error('Error fetching pools:', poolsResponse.error);
                    setError("POOLS FETCH ERROR: " + poolsResponse.error);
                    setLoadStatus("Error loading data. Please check your authentication.");
                    return;
                }
                pools = poolsResponse.data;

                // Get events
                const geResponse = await fetchEvents();
                if (geResponse.error) {
                    console.error('Error fetching events:', geResponse.error);
                    setError("EVENTS FETCH ERROR: " + geResponse.error);
                    setLoadStatus("Error loading data. Please check your authentication.");
                    return;
                }
                events = geResponse.data;

                // Lazy load tier 2 prompts for all eligible events
                const loadTier2Prompts = async () => {
                    try {
                        // Collect all event codes from eligible events
                        const eventCodes: string[] = [];
                        for (const parentEvent of events) {
                            if (typeof parentEvent.subEvents !== 'undefined' &&
                                checkEligibility(parentEvent.config.pool, student, parentEvent.aid, pools, parentEvent)) {
                                eventCodes.push(parentEvent.aid);
                            }
                        }

                        if (eventCodes.length > 0) {
                            const eventCodesString = eventCodes.join(',');

                            const tier2Response = await fetchTier2Prompts(eventCodesString, currentLanguage);
                            if (!tier2Response.error) {

                                const currentPrompts = promptsAccumuator || {};

                                // Deep merge tier 2 prompts with existing prompts
                                const combinedPrompts = { ...currentPrompts };
                                for (const [eventCode, promptNames] of Object.entries(tier2Response.data)) {
                                    if (!combinedPrompts[eventCode]) {
                                        combinedPrompts[eventCode] = {};
                                    }
                                    for (const [promptName, languages] of Object.entries(promptNames)) {
                                        if (!combinedPrompts[eventCode][promptName]) {
                                            combinedPrompts[eventCode][promptName] = {};
                                        }
                                        // Merge languages, tier 2 takes precedence for overlapping languages
                                        combinedPrompts[eventCode][promptName] = {
                                            ...combinedPrompts[eventCode][promptName],
                                            ...languages
                                        };
                                    }
                                }

                                // Always load English tier 2 prompts as fallback if language is not English
                                if (currentLanguage !== 'English') {
                                    const englishTier2Response = await fetchTier2Prompts(eventCodesString, 'English');
                                    if (!englishTier2Response.error) {
                                        // Deep merge English tier 2 prompts, but don't overwrite existing language prompts
                                        for (const [eventCode, promptNames] of Object.entries(englishTier2Response.data)) {
                                            if (!combinedPrompts[eventCode]) {
                                                combinedPrompts[eventCode] = {};
                                            }
                                            for (const [promptName, languages] of Object.entries(promptNames)) {
                                                if (!combinedPrompts[eventCode][promptName]) {
                                                    combinedPrompts[eventCode][promptName] = {};
                                                }
                                                // Merge English prompts, but don't overwrite existing language prompts
                                                combinedPrompts[eventCode][promptName] = {
                                                    ...combinedPrompts[eventCode][promptName],
                                                    ...languages
                                                };
                                            }
                                        }
                                    }
                                }

                                setPrompts(combinedPrompts);
                                setTier2PromptsLoaded(true);
                            } else {
                                console.warn('Failed to load tier 2 prompts:', tier2Response.error);
                            }
                        }
                    } catch (error) {
                        console.warn('Error loading tier 2 prompts:', error);
                    }
                };

                // Find participant
                const fpResponse = await fetchParticipant(pid as string);
                student = fpResponse.data;
                setStudent(student);

                if (typeof fpResponse.data.err !== 'undefined') {
                    console.log("FIND STUDENT ERROR: ", fpResponse);
                    setError("FIND STUDENT ERROR: " + pid + " " + fpResponse.data.err);
                    setLoadStatus("Error loading data. Please check your authentication.");
                    return;
                }

                // Initialize language from student preference
                if (student.writtenLangPref) {
                    initializeLanguage(student.writtenLangPref);
                }

                // Set default email preferences
                if (typeof student.emailPreferences == 'undefined') {
                    student.emailPreferences = { videoNotify: true, offering: true, localPractice: false };
                }

                // Record dashboard visit
                if (typeof student.programs[event.aid] === 'undefined') {
                    student.programs[event.aid] = {};
                }
                const date = new Date();
                if (typeof student.programs[event.aid].clickCount === 'undefined') {
                    student.programs[event.aid].clickCount = 0;
                }
                student.programs[event.aid].clickTime = date.toISOString();
                student.programs[event.aid].clickCount += 1;
                await updateStudentEventField(pid as string, 'clickCount', student.programs[event.aid].clickCount);
                await updateStudentEventField(pid as string, 'clickTime', student.programs[event.aid].clickTime);

                // Set display data
                setName(student.first + ' ' + student.last);
                setDisplayPid(pid as string);
                setEMail(student.email);
                setKMStatus(typeof student.kmCache !== 'undefined');
                if (typeof student.kmCache !== 'undefined') {
                    setKMCache(student.kmCache);
                }

                // Check mantra control eligibility
                const mantraCountPoolConfig = await fetchConfig('mantraCountPool');
                const shouldShowMantraControl = !mantraCountPoolConfig ||
                    (mantraCountPoolConfig.value && checkEligibility(mantraCountPoolConfig.value, student, 'mantra', pools));
                setShowMantraControl(shouldShowMantraControl);

                // Update media list
                updateMediaList();

                // Lazy load tier 2 prompts for all eligible events
                loadTier2Prompts();


                // Setup Pusher for real-time updates
                try {
                    pusherChannels = new Pusher("0ecad01bb9fe0977da61", { cluster: 'mt1' });
                    pusherChannel = pusherChannels.subscribe(REGCOMPLETE_WEBHOOK_CHANNEL);
                    pusherChannel.bind(pid, function (data: any) {
                        console.log("WEBHOOK:", data);
                        setLoaded(false);
                        fetchParticipant(pid as string).then((fpResponse) => {
                            student = fpResponse.data;
                            setStudent(student);
                            if (typeof fpResponse.data.err !== 'undefined') {
                                console.log("FIND STUDENT ERROR: ", fpResponse);
                                setError("FIND STUDENT ERROR: " + pid + " " + fpResponse.data.err);
                                setLoadStatus("Error loading data. Please check your authentication.");
                            } else {
                                updateMediaList();
                                setError(null);
                                setLoaded(true);
                            }
                        }).catch((err) => {
                            console.log("fetchParticipant err:", err);
                            setError("FETCHPARTICIPANT ERROR: " + JSON.stringify(err));
                            setLoadStatus("Error loading data. Please check your authentication.");
                        });
                    });
                } catch (err) {
                    console.log("PUSHER SETUP ERR:", err);
                    // Don't fail the entire initialization for Pusher errors
                }

                setError(null);
                setLoaded(true);
                setLoadStatus("");
            } catch (err) {
                console.log("Initialization error:", err);
                setError("INITIALIZATION ERROR: " + JSON.stringify(err));
                setLoadStatus("Error loading data. Please check your authentication.");
            }
        };

        initializeData();
    }, [router.isReady, pid]);

    const forceRender = () => {
        updateMediaList();
        setValue(value + 1);
    };

    const isAudioOpen = (audioKey: string) => Boolean(displayAudioControl[audioKey]);

    const onAudioToggle = (audioKey: string) => {
        Object.keys(displayAudioControl).forEach((controlKey) => {
            if (controlKey !== audioKey) {
                displayAudioControl[controlKey] = false;
            }
        });
        displayAudioControl[audioKey] = !displayAudioControl[audioKey];
        // Re-render only; avoid updateMediaList() so EmbeddedAudio language and playback
        // state is preserved on open.
        setValue((v) => v + 1);
    };

    const isVideoOpen = (videoKey: string) => Boolean(displayVideoControl[videoKey]);

    /**
     * A video entry tagged with `retreats` (whichRetreatsConfig keys) is only for students
     * registered for at least one of those retreats. Untagged entries are for everyone.
     * `accessAid` is the event whose offering granted media access: the event itself, or its
     * offering companion. A companion's retreats have their own keys (e.g. vajrayana1/vajrayana2
     * vs vajrayana), so for companion access retreats are matched by their whichRetreatsConfig pool.
     * Presentation only, like the offering check: the ids are in the event record.
     */
    const videoEntryVisibleToStudent = (entry: any, parentEvent: any, accessAid?: string | false): boolean => {
        const retreats = entry?.retreats;
        if (!Array.isArray(retreats) || retreats.length === 0) return true;

        const programAid = accessAid || parentEvent?.aid;
        const program = student?.programs?.[programAid];
        if (!program || program.withdrawn) return false;
        const registered = Object.keys(program.whichRetreats || {}).filter((key) => Boolean(program.whichRetreats[key]));

        if (programAid === parentEvent?.aid) {
            return retreats.some((key: string) => registered.includes(key));
        }

        // Companion access: a companion event without retreats covers the whole event
        const companionConfig = events.find((ev: any) => ev?.aid === programAid)?.config?.whichRetreatsConfig;
        if (!companionConfig) return true;
        const entryPools = retreats
            .map((key: string) => parentEvent?.config?.whichRetreatsConfig?.[key]?.pool)
            .filter(Boolean);
        return registered.some((key) => {
            const pool = companionConfig[key]?.pool;
            return Boolean(pool) && entryPools.includes(pool);
        });
    };

    const onVideoToggle = (videoKey: string) => {
        Object.keys(displayVideoControl).forEach((controlKey) => {
            if (controlKey !== videoKey) {
                displayVideoControl[controlKey] = false;
            }
        });
        displayVideoControl[videoKey] = !displayVideoControl[videoKey];
        // Re-render only; avoid updateMediaList() so EmbeddedVideo language state is preserved on open.
        setValue((v) => v + 1);
    };

    const updateMediaList = () => {
        // Reset all lists
        liturgyList = [];
        videoList = [];
        videoListByYear = {};
        audioList = [];
        audioListByYear = {};
        showcaseMasterList = [];
        eventList = [];
        scheduleList = [];

        // Add control items
        eventList.push({
            key: 'current',
            eventname: 'controlTitleEvents',
            tag: 'control',
            control: 'event',
            subEventDisplayName: null,
            date: '2222-22-22',
            complete: false,
            bg: 'gray',
            indent: 0
        });

        liturgyList.push({
            key: 'liturgies',
            eventname: 'controlTitleLiturgies',
            tag: 'control',
            control: 'liturgy',
            subEventDisplayName: null,
            date: '2222-22-22',
            complete: true,
            bg: 'gray',
            indent: 0
        });

        videoList.push({
            key: 'videos',
            eventname: 'controlTitleVideos',
            tag: 'control',
            control: 'video',
            subEventDisplayName: null,
            date: '2222-22-22',
            complete: true,
            bg: 'gray',
            indent: 0
        });

        audioList.push({
            key: 'audios',
            eventname: 'controlTitleAudio',
            tag: 'control',
            control: 'audio',
            subEventDisplayName: null,
            date: '2222-22-22',
            complete: true,
            bg: 'gray',
            indent: 0
        });

        mantraList.push({
            key: 'mantra',
            eventname: 'controlTitleMantraCounter',
            tag: 'control',
            control: 'mantra',
            subEventDisplayName: null,
            date: '2222-22-22',
            complete: true,
            bg: 'gray',
            indent: 0
        });

        SCHEDULES.forEach(schedule => {
            scheduleList.push({
                key: schedule.control,
                eventname: schedule.titlePrompt,
                contentPrompt: schedule.contentPrompt,
                tag: 'control',
                control: schedule.control,
                subEventDisplayName: null,
                date: '2222-22-22',
                complete: true,
                bg: 'gray',
                indent: 0
            });
        });

        const compareDates = (a: any, b: any) => {
            // latest first
            if (a.date > b.date) return -1;
            if (a.date < b.date) return 1;
            return 0;
        };

        const compareNames = (a: any, b: any) => {
            // alphabetical
            if (a.displayOrder > b.displayOrder) return 1;
            if (a.displayOrder < b.displayOrder) return -1;
            return 0;
        };

        // Process events
        for (const parentEvent of events) {
            // Skip events without subEvents
            if (typeof parentEvent.subEvents === 'undefined') {
                continue;
            }

            // Check eligibility
            if (!checkEligibility(parentEvent.config.pool, student, parentEvent.aid, pools, parentEvent)) {
                continue;
            }

            // Pre-fetch v2 registration links for eligible events when configured
            if (parentEvent?.config?.reglinkv2) {
                void ensureRegLinkV2(parentEvent.aid);
            }

            // Set regional coordinator email
            if (student.country === "United States" ||
                student.country === "Canada" ||
                student.country === "Mexico" ||
                student.country === "Chile" ||
                student.country === "Brazil") {
                parentEvent.coordEmail = parentEvent.config.coordEmailAmericas;
            } else {
                parentEvent.coordEmail = parentEvent.config.coordEmailEurope;
            }

            // Process showcase events
            if (typeof parentEvent.showcaseVideoList !== 'undefined') {
                if (typeof displayControl[parentEvent.aid + '-showcase'] === 'undefined') {
                    displayControl[parentEvent.aid + '-showcase'] = false;
                }
                showcaseMasterList.push([]);
                let showcaseMasterListIndex = showcaseMasterList.length - 1;
                showcaseMasterList[showcaseMasterListIndex].push({
                    key: 'showcase',
                    eventname: parentEvent.showcaseControlTitle,
                    tag: 'control',
                    control: parentEvent.aid + '-showcase',
                    subEventDisplayName: null,
                    date: '2222-22-22',
                    complete: true,
                    parentEvent: parentEvent,
                    bg: 'gray',
                    indent: 16
                });

                // Add showcase videos
                for (const showcaseElement of parentEvent.showcaseVideoList) {
                    for (const pev of events) {
                        if (pev.aid == showcaseElement.aid) {
                            if (typeof pev.subEvents[showcaseElement.subevent] !== 'undefined') {
                                let eventName = promptLookupAIDSpecific(pev.aid, pev.config.aidAlias, 'title');
                                var subEventDisplayName;
                                if (Object.keys(pev.subEvents).length == 1) {
                                    subEventDisplayName = null;
                                } else {
                                    subEventDisplayName = promptLookupAIDSpecific(pev.aid, pev.config.aidAlias, showcaseElement.subevent);
                                }
                                showcaseMasterList[showcaseMasterListIndex].push({
                                    key: pev.name + showcaseElement.subevent,
                                    tag: parentEvent.aid + '-showcase',
                                    eventname: eventName,
                                    subEventDisplayName: subEventDisplayName,
                                    subEventName: showcaseElement.subevent,
                                    date: pev.subEvents[showcaseElement.subevent].date,
                                    complete: true,
                                    parentEvent: pev,
                                    subEvent: pev.subEvents[showcaseElement.subevent]
                                });
                            }
                        }
                    }
                }
                showcaseMasterList[showcaseMasterListIndex].sort(compareDates);
                continue;
            }

            // Process sub-events
            for (const [subEventName, subEvent] of Object.entries(parentEvent.subEvents)) {
                const subEventObj = subEvent as any; // Cast to any to access properties
                var subEventDisplayName;
                if (Object.keys(parentEvent.subEvents).length == 1) {
                    subEventDisplayName = null;
                } else {
                    subEventDisplayName = promptLookupAIDSpecific(parentEvent.aid, parentEvent.config.aidAlias, subEventName);
                }

                if (typeof subEventObj.eventOnDeck === 'undefined' || !subEventObj.eventOnDeck) {
                    continue;
                }

                let eventName = promptLookupAIDSpecific(parentEvent.aid, parentEvent.config.aidAlias, 'title');

                if (subEventObj.eventComplete) {
                    if (typeof subEventObj.embeddedPDFList !== 'undefined') {
                        liturgyList.push({
                            key: parentEvent.name + subEventName,
                            tag: 'liturgy',
                            eventname: eventName,
                            subEventDisplayName: subEventDisplayName,
                            subEventName: subEventName,
                            date: subEventObj.date,
                            complete: subEventObj.eventComplete,
                            parentEvent: parentEvent,
                            subEvent: subEventObj
                        });
                    } else {
                        // Add to year-specific video list
                        const year = subEventObj.date.substring(0, 4);
                        if (!videoListByYear[year]) {
                            videoListByYear[year] = [];
                        }
                        videoListByYear[year].push({
                            key: parentEvent.name + subEventName,
                            tag: 'video',
                            eventname: eventName,
                            subEventDisplayName: subEventDisplayName,
                            subEventName: subEventName,
                            date: subEventObj.date,
                            complete: subEventObj.eventComplete,
                            parentEvent: parentEvent,
                            subEvent: subEventObj
                        });

                        // Audio mirrors the video list, but is only listed where audio
                        // actually exists. The dashboard's own eligibility filtering
                        // decides what is listed; the API re-checks it before minting a
                        // playback URL, so this list is presentation, not authorization.
                        if (Array.isArray(subEventObj.embeddedAudioList) && subEventObj.embeddedAudioList.length > 0) {
                            if (!audioListByYear[year]) {
                                audioListByYear[year] = [];
                            }
                            audioListByYear[year].push({
                                key: parentEvent.name + subEventName + '-audio',
                                tag: 'audio',
                                eventname: eventName,
                                subEventDisplayName: subEventDisplayName,
                                subEventName: subEventName,
                                date: subEventObj.date,
                                complete: subEventObj.eventComplete,
                                parentEvent: parentEvent,
                                subEvent: subEventObj
                            });
                        }
                    }
                } else {
                    eventList.push({
                        key: parentEvent.name + subEventName,
                        aid: parentEvent.aid,
                        tag: 'event',
                        eventname: eventName,
                        subEventDisplayName: subEventDisplayName,
                        subEventName: subEventName,
                        date: subEventObj.date,
                        complete: subEventObj.eventComplete,
                        parentEvent: parentEvent,
                        subEvent: subEventObj
                    });
                }
            }
        }

        // Years that must appear in the libraries before they have any recording.
        ALWAYS_LISTED_MEDIA_YEARS.forEach(year => {
            if (!videoListByYear[year]) videoListByYear[year] = [];
            if (!audioListByYear[year]) audioListByYear[year] = [];
        });

        // Sort all lists
        eventList.sort(compareDates);
        liturgyList.sort(compareDates);
        videoList.sort(compareDates);
        Object.values(videoListByYear).forEach(list => list.sort(compareDates));
        Object.values(audioListByYear).forEach(list => list.sort(compareDates));

        // Initialize year-specific controls dynamically
        Object.keys(videoListByYear).forEach(year => {
            const controlKey = `video-year-${year}`;
            if (!(controlKey in displayControl)) {
                displayControl[controlKey] = false;
            }
        });
        Object.keys(audioListByYear).forEach(year => {
            const controlKey = `audio-year-${year}`;
            if (!(controlKey in displayControl)) {
                displayControl[controlKey] = false;
            }
        });


    };

    // Continue with the rest of the component...

    const KMStatus = () => {
        if (!kmStatus) {
            return (
                <>
                    <div dangerouslySetInnerHTML={promptLookupHTML('rcpNoAccount')} />
                </>
            );
        } else {
            return (
                <>
                    {promptLookup('rcpAccountFound')}
                </>
            );
        }
    };

    const DisplayEmailIFrame = (
        el: any,
        state: string,
        prompt?: string,
        embeddedEmailLinksOverride?: Record<string, string>,
        options?: { rootLevelStages?: boolean }
    ) => {
        const [iFrameData, setIFrameData] = useState("<p>Loading...</p>");
        const [englishOnlyNote, setEnglishOnlyNote] = useState<string | null>(null);

        useEffect(() => {
            const embeddedEmailLinks =
                embeddedEmailLinksOverride ||
                (el?.subEvent?.embeddedEmails ? el.subEvent.embeddedEmails[state] : undefined);
            if (!embeddedEmailLinks) return;

            const languageName = typeof student.writtenLangPref !== 'undefined' ? student.writtenLangPref : 'English';
            const languageNameToCode: Record<string, string> = {
                English: 'EN',
                Spanish: 'SP',
                Portuguese: 'PT',
                French: 'FR',
                German: 'DE',
                Italian: 'IT',
                Czech: 'CZ',
            };

            // Root-level embedded emails use 2-letter language codes; sub-event embedded emails use names.
            // Try both to keep backward compatibility.
            const preferredKeys: string[] = [];
            preferredKeys.push(languageName);
            if (languageNameToCode[languageName]) preferredKeys.push(languageNameToCode[languageName]);
            // Common fallbacks
            preferredKeys.push('English');
            preferredKeys.push('EN');

            let pageLink: string | undefined;
            let usedFallback = false;
            for (const key of preferredKeys) {
                if (typeof embeddedEmailLinks[key] !== 'undefined') {
                    pageLink = embeddedEmailLinks[key];
                    usedFallback = key !== languageName && key !== languageNameToCode[languageName];
                    break;
                }
            }

            if (usedFallback) {
                setEnglishOnlyNote(promptLookup('emailLanguageNotAvailable'));
            }

            if (pageLink) {
                (async () => {
                    try {
                        const response = await fetch(pageLink);
                        let pageData = await response.text();

                        // Macro support (subset of email-agent email_sender() behavior)
                        const fullName = `${student.first || ''} ${student.last || ''}`.trim();
                        const pidString = String(pid || '');
                        const aidString = String(el?.parentEvent?.aid || '');
                        const tangra = String(el?.parentEvent?.config?.tangra || '').trim();

                        // Determine the correct hash for reglinkv2 expansion:
                        // - Dashboard auth flow uses `hash` for student-dashboard host
                        // - Registration links require the register app hash (server-generated)
                        let regAppHash: string | null = null;
                        let regAppLink = '#';
                        try {
                            if (el?.parentEvent?.config?.reglinkv2 && pid && hash) {
                                const linkOrRedirect = await authGetRegistrationLink(
                                    pid as string,
                                    hash as string,
                                    pid as string,
                                    aidString
                                );
                                if (!(linkOrRedirect && typeof linkOrRedirect === 'object' && 'redirected' in linkOrRedirect)) {
                                    const url = new URL(String(linkOrRedirect));
                                    regAppHash = url.searchParams.get('hash');
                                    regAppLink = appendCallbackParam(String(linkOrRedirect));
                                }
                            }
                        } catch (e) {
                            // best-effort; will fall back below
                        }

                        // Strip leading image banner for root-level stage emails (banner is already shown on the card)
                        if (options?.rootLevelStages) {
                            // Remove the first <img ...> tag (self-closing or paired). Root-level stage emails
                            // already have the event banner displayed in the UI.
                            pageData = pageData.replace(/<img\b[^>]*\/>/i, '');
                            pageData = pageData.replace(/<img\b[^>]*>\s*(?:<\/img>)?/i, '');
                        }

                        // #if / #else / #endif (same semantics as email-agent); run first so
                        // macros inside discarded branches are never expanded
                        pageData = applyEmailConditionals(pageData, {
                            student,
                            event: el?.parentEvent,
                            checkEligibility,
                            pools,
                        });

                        // Support selected #macros used by email-agent templates
                        if (pageData.includes('#salutation')) {
                            const salutation = promptLookup('salutation');
                            pageData = pageData.replace(/#salutation/g, salutation);
                        }
                        if (pageData.includes('#reglink')) {
                            const promptKey = el?.parentEvent?.config?.reglinkv2 ? 'reglinkv2' : 'reglink';
                            const eventSpecific = promptLookupAIDSpecific(el.parentEvent.aid, el.parentEvent.config?.aidAlias, promptKey);
                            const reglinkText = eventSpecific.includes('-unknown')
                                ? promptLookup(promptKey) // fall back to dashboard aid
                                : eventSpecific;
                            pageData = pageData.replace(/#reglink/g, reglinkText);
                        }

                        // #retreats / ||retreats|| (root-level embedded emails)
                        // Mirrors email-agent behavior: list selected whichRetreats as localized labels.
                        // Note: Some editors escape '#' as '&#35;' or '&#x23;'.
                        const retreatsMacroRe = /(#retreats|\|\|retreats\|\||&#35;retreats;?|&#x23;retreats;?)/gi;
                        if (retreatsMacroRe.test(pageData)) {
                            try {
                                const event = el?.parentEvent;
                                const eventAid = String(event?.aid || '');
                                const whichCfg = event?.config?.whichRetreatsConfig;
                                const whichSelected = student?.programs?.[eventAid]?.whichRetreats;
                                if (!whichCfg || typeof whichCfg !== 'object') {
                                    throw new Error(`Missing event.config.whichRetreatsConfig for aid='${eventAid}'`);
                                }
                                if (!whichSelected || typeof whichSelected !== 'object') {
                                    throw new Error(`Missing student.programs['${eventAid}'].whichRetreats`);
                                }

                                const keys = Object.keys(whichSelected).sort();
                                const items: string[] = [];
                                for (const key of keys) {
                                    if (!whichSelected[key]) continue;
                                    const cfg = (whichCfg as any)[key];
                                    const promptKey = cfg?.prompt;
                                    if (!promptKey) continue;

                                    const eventSpecific = promptLookupAIDSpecific(eventAid, event?.config?.aidAlias, promptKey);
                                    const label = eventSpecific.includes('-unknown')
                                        ? promptLookup(promptKey) // fall back to dashboard aid
                                        : eventSpecific;
                                    items.push(`<li><b>${label}</b></li>`);
                                }

                                const retreatsHtml = items.length ? `<ul>${items.join('')}</ul>` : '';
                                pageData = pageData.replace(retreatsMacroRe, retreatsHtml);
                            } catch (e) {
                                console.warn('Embedded email #retreats macro expansion failed:', e);
                                // Fail soft: remove the macro so it doesn't show raw tokens to the user
                                pageData = pageData.replace(retreatsMacroRe, '');
                            }
                        }

                        // Emails written before the event moved to registration v2 carry v1 links.
                        // As with regLink below, never leave a v1 link for these events: use an
                        // inert '#' if the server link is unavailable.
                        if (el?.parentEvent?.config?.reglinkv2) {
                            pageData = rewriteRegistrationLinks(pageData, aidString, regAppLink);
                        }

                        pageData = pageData.replace(/\|\|name\|\|/g, fullName);
                        pageData = pageData.replace(/\|\|coord-email\|\|/g, el.parentEvent.coordEmail);
                        pageData = pageData.replace(/123456789/g, pidString);
                        pageData = pageData.replace(/\|\|pid\|\|/g, pidString);
                        pageData = pageData.replace(/\|\|aid\|\|/g, aidString);
                        // Prefer the register app hash for reglinkv2; fall back to dashboard hash if unavailable
                        pageData = pageData.replace(/\|\|hash\|\|/g, regAppHash || String(hash || ''));
                        if (tangra) {
                            pageData = pageData.replace(/\|\|taid\|\|/g, tangra);
                        }

                        // Registered-student email: surface any Zoom link it contains so the
                        // subevent doesn't also need zoomLink entered by hand.
                        if (state === 'reg-confirm') {
                            const emailZoomLink = findZoomLinkInEmailHtml(pageData);
                            if (emailZoomLink) {
                                const zoomKey = `${el?.parentEvent?.aid}#${el?.subEventName}`;
                                setEmailZoomLinks(prev => prev[zoomKey] === emailZoomLink ? prev : { ...prev, [zoomKey]: emailZoomLink });
                            }
                        }

                        setIFrameData(pageData);
                    } catch (err) {
                        setIFrameData("<p>Error: Embedded Email fails: " + JSON.stringify(err) + "</p>");
                    }
                })();
            } else {
                setIFrameData("<p>Error: No embedded email available for your language.</p>");
            }
        }, [embeddedEmailLinksOverride, state, options?.rootLevelStages]);

        return (
            <>
                {englishOnlyNote ? <>{englishOnlyNote} <br></br></> : null}
                <br></br>
                <div dangerouslySetInnerHTML={promptLookupHTML('relatedEmail')} />
                <ReactSrcDocIframe srcDoc={iFrameData} width="640" height="360" frameBorder="1" />
            </>
        );
    };

    const mediaElement = (el: any) => {
        // Not offered, build reg link
        const regLinkV1 = "https://reg.slsupport.link/?pid=" + pid + "&aid=" + el.parentEvent.aid + "&callback=" + REGCOMPLETE_WEBHOOK_CHANNEL;
        const useRegLinkV2 = Boolean(el?.parentEvent?.config?.reglinkv2);
        if (useRegLinkV2) {
            void ensureRegLinkV2(el.parentEvent.aid);
        }
        // reglinkv2 links need the server-generated hash, so never fall back to the v1 link for them;
        // use an inert '#' until the server link has loaded.
        const regLink = useRegLinkV2 ? (regLinkV2ByAid[el.parentEvent.aid] || '#') : regLinkV1;

        const ConditionalEMail = (state: string, prompt?: string, rootStageOverride?: 'eligible-registration' | 'welcome' | 'acceptance') => {
            // Prefer sub-event embeddedEmails (existing behavior)
            const subEventEmails = el?.subEvent?.embeddedEmails;
            if (subEventEmails && subEventEmails[state]) {
                if (state == 'accept' && subEventEmails['reg-confirm']) {
                    state = 'reg-confirm';
                }
                return <>{DisplayEmailIFrame(el, state, prompt)}</>;
            }

            // Optional new location: event-level embeddedEmails keyed by subevent then stage
            const rootEmailsForSubEvent = el?.parentEvent?.embeddedEmails?.[el?.subEventName];
            if (!rootEmailsForSubEvent) return null;

            // Map legacy states to root stages unless explicitly overridden
            const stage =
                rootStageOverride ||
                (state === 'reg-confirm' ? 'welcome'
                    : state === 'reg' ? 'eligible-registration'
                        : undefined);
            if (!stage) return null;

            const links = rootEmailsForSubEvent?.[stage];
            if (!links) return null;
            return <>{DisplayEmailIFrame(el, state, prompt, links, { rootLevelStages: true })}</>;
        };

        if (!el.complete) {
            // Event is today or in the future, treat it as a live event
            const ConditionalTimes = () => {
                if (typeof el.subEvent.timeString === 'undefined') {
                    return null;
                } else {
                    return (
                        <>
                            <div dangerouslySetInnerHTML={{ __html: el.subEvent.timeString }} />
                        </>
                    );
                }
            };

            // Check if registered
            if (el.parentEvent.config.offeringPresentation !== 'installments' &&
                typeof student.programs[el.parentEvent.aid] !== 'undefined' &&
                typeof student.programs[el.parentEvent.aid].offeringHistory !== 'undefined' &&
                typeof student.programs[el.parentEvent.aid].offeringHistory[el.subEventName] !== 'undefined') {

                const ConditionalZoomLink = () => {
                    if (el.parentEvent.config.inPerson) {
                        return null;
                    }
                    // A zoomLink entered on the subevent wins; otherwise use one found in the email
                    const zoomLink = el.subEvent.zoomLink ||
                        emailZoomLinks[`${el.parentEvent.aid}#${el.subEventName}`];
                    if (!zoomLink) {
                        return (
                            <>
                                {promptLookup('zoomLinkNotAvailable')}
                            </>
                        );
                    } else {
                        return (
                            <>
                                <div dangerouslySetInnerHTML={promptLookupHTMLWithArgs('zoomLink', zoomLink, zoomLink)} />
                            </>
                        );
                    }
                };

                return (
                    <>
                        <ConditionalTimes />
                        <div dangerouslySetInnerHTML={promptLookupHTML('eventRegistered')} />
                        <ConditionalZoomLink />
                        {ConditionalEMail('reg-confirm')}
                    </>
                );
            } else {
                // Not registered - show registration options
                if (el.parentEvent.config.offeringPeriodClosed) {
                    return (
                        <>
                            <div dangerouslySetInnerHTML={promptLookupHTMLWithArgs('offeringPeriodClosed', el.parentEvent.coordEmail)} />
                        </>
                    );
                }

                if (el.parentEvent.config.needAcceptance) {
                    // Handle acceptance required events
                    if (typeof student.programs[el.parentEvent.aid] !== 'undefined' && student.programs[el.parentEvent.aid].accepted) {
                        return (
                            <>
                                <ConditionalTimes />
                                <div dangerouslySetInnerHTML={promptLookupHTMLWithArgs('acceptedNotOffered', regLink)} />
                                {ConditionalEMail('reg', undefined, 'acceptance')}
                            </>
                        );
                    } else {
                        if (typeof student.programs[el.parentEvent.aid] !== 'undefined' && student.programs[el.parentEvent.aid].join) {
                            return (
                                <>
                                    <ConditionalTimes />
                                    <div dangerouslySetInnerHTML={promptLookupHTML('notAccepted')} />
                                    {ConditionalEMail('reg', 'recent')}
                                </>
                            );
                        } else {
                            if (el.parentEvent.config.applicationPeriodClosed) {
                                return (
                                    <>
                                        <ConditionalTimes />
                                        <div dangerouslySetInnerHTML={promptLookupHTML('applicationPeriodClosed')} />
                                    </>
                                );
                            }

                            if (el.subEvent.regLinkAvailable) {
                                return (
                                    <>
                                        <ConditionalTimes />
                                        <div dangerouslySetInnerHTML={promptLookupHTMLWithArgs('notApplied', regLink)} />
                                        {ConditionalEMail('reg')}
                                    </>
                                );
                            } else {
                                return (
                                    <>
                                        <ConditionalTimes />
                                        <div dangerouslySetInnerHTML={promptLookupHTML('registrationNotOpen')} />
                                        {ConditionalEMail('std')}
                                    </>
                                );
                            }
                        }
                    }
                } else {
                    // No acceptance needed
                    if (el.subEvent.noRegRequired) {
                        let emailState = 'reg-confirm';
                        if (null === ConditionalEMail('reg-confirm')) {
                            emailState = 'reg';
                        }
                        return (
                            <>
                                <ConditionalTimes />
                                {ConditionalEMail(emailState)}
                            </>
                        );
                    }

                    if (el.subEvent.regLinkAvailable) {
                        return (
                            <>
                                <ConditionalTimes />
                                <div dangerouslySetInnerHTML={promptLookupHTMLWithArgs('eventRegister', regLink)} />
                                {ConditionalEMail('reg')}
                            </>
                        );
                    } else {
                        return (
                            <>
                                <ConditionalTimes />
                                <div dangerouslySetInnerHTML={promptLookupHTML('registrationNotOpen')} />
                                {ConditionalEMail('std')}
                            </>
                        );
                    }
                }
            }
        }

        // Event is completed - show media
        if (!el.subEvent.embeddedVideoList && !el.subEvent.embeddedPDFList && !el.subEvent.embeddedAudioList) {
            return (
                <>
                    {promptLookup('mediaNotAvailable')}
                </>
            );
        }

        // Check if offering is complete
        let offeringComplete = false;
        let offeringCompleteAID: string | false = false;

        if (el.parentEvent.config.eligibleOnlyMediaAccess) {
            offeringComplete = true;
            offeringCompleteAID = el.parentEvent.aid;
        } else {
            if (typeof student.programs[el.parentEvent.aid] !== 'undefined' &&
                typeof student.programs[el.parentEvent.aid].offeringHistory !== 'undefined') {
                if (el.parentEvent.config.offeringPresentation !== 'installments') {
                    if (typeof student.programs[el.parentEvent.aid].offeringHistory[el.subEventName] !== 'undefined') {
                        offeringComplete = true;
                        offeringCompleteAID = el.parentEvent.aid;
                    }
                } else {
                    // Installments record payments under retreat.installments, not retreat.offeringSKU
                    if (subeventHasOfferingActivity(student.programs[el.parentEvent.aid].offeringHistory.retreat)) {
                        offeringComplete = true;
                        offeringCompleteAID = el.parentEvent.aid;
                    }
                }
            }
        }

        if (!offeringComplete) {
            // Check for companion events
            if (typeof el.subEvent.offeringCompanionAID !== 'undefined' &&
                typeof el.subEvent.offeringCompanionSubEvent !== 'undefined') {
                if (typeof student.programs[el.subEvent.offeringCompanionAID] !== 'undefined') {
                    if (typeof student.programs[el.subEvent.offeringCompanionAID].offeringHistory !== 'undefined') {
                        if (typeof student.programs[el.subEvent.offeringCompanionAID].offeringHistory[el.subEvent.offeringCompanionSubEvent] !== 'undefined') {
                            offeringComplete = true;
                            offeringCompleteAID = el.subEvent.offeringCompanionAID;
                        }
                    }
                }
            }
        }

        if (!offeringComplete) {
            if (typeof el.parentEvent.config.mediaAttendeesOnly !== 'undefined' && el.parentEvent.config.mediaAttendeesOnly) {
                return (
                    <>
                        <div dangerouslySetInnerHTML={promptLookupHTML('mediaAttendeesOnly')} />
                    </>
                );
            }

            if (el.subEvent.embeddedPDFList) {
                const ConditionalPrintedLiturgyAvailable = () => {
                    if (typeof el.subEvent.kalapaMediaPrintLink === 'undefined') {
                        return null;
                    }
                    return (
                        <>
                            <div dangerouslySetInnerHTML={promptLookupHTMLWithArgsAIDSpecific(el.parentEvent.aid, 'mediaOfferingPrint', el.subEvent.kalapaMediaPrintLink)} />
                        </>
                    );
                };
                return (
                    <>
                        <div dangerouslySetInnerHTML={promptLookupHTMLAIDSpecific(el.parentEvent.aid, 'mediaOfferingDescription')} />
                        {ConditionalPrintedLiturgyAvailable()}
                        <div dangerouslySetInnerHTML={promptLookupHTMLWithArgsAIDSpecific(el.parentEvent.aid, 'mediaOfferingPDF', regLink)} />
                        {ConditionalEMail('reg')}
                    </>
                );
            }
            return (
                <>
                    <div dangerouslySetInnerHTML={promptLookupHTMLWithArgs('mediaOffering', regLink)} />
                    {ConditionalEMail('reg')}
                </>
            );
        }

        // Show media content.
        // An audio row renders audio even when the same sub-event also has video: the two
        // are listed in separate sections, and el.tag says which one this row is.
        if (el.tag === 'audio' && Array.isArray(el.subEvent.embeddedAudioList)) {
            const preferredAudioLanguage =
                typeof student.writtenLangPref !== 'undefined' ? student.writtenLangPref : 'English';

            return (
                <>
                    {el.subEvent.embeddedAudioList.map((aud: any, index: number) => (
                        <EmbeddedAudio
                            key={`${el.key}-audio-${index}`}
                            audioKey={`${el.key}-audio-${index}`}
                            audioEntry={aud}
                            preferredLanguage={preferredAudioLanguage}
                            parentEventAid={el.parentEvent.aid}
                            parentEventAidAlias={el.parentEvent.config?.aidAlias}
                            subEventName={el.subEventName}
                            index={index}
                            pid={pid as string}
                            hash={hash as string}
                            eventTitle={el.eventname}
                            sessionLabel={el.subEventDisplayName ?? undefined}
                            artworkUrl={el.parentEvent.config?.eventImage}
                            isAudioOpen={isAudioOpen}
                            onAudioToggle={onAudioToggle}
                        />
                    ))}
                </>
            );
        }

        if (typeof el.subEvent.embeddedVideoList !== 'undefined') {
            const preferredVideoLanguage =
                typeof student.writtenLangPref !== 'undefined' ? student.writtenLangPref : 'English';

            return (
                <>
                    {orderVideoEntriesByRetreat(el.subEvent.embeddedVideoList, el.parentEvent.config?.whichRetreatsConfig).map(({ entry: vid, index }) => (
                        !videoEntryVisibleToStudent(vid, el.parentEvent, offeringCompleteAID) ? null :
                        <EmbeddedVideo
                            key={`${el.key}-video-${index}`}
                            videoKey={`${el.key}-video-${index}`}
                            videoEntry={vid}
                            preferredLanguage={preferredVideoLanguage}
                            parentEventAid={el.parentEvent.aid}
                            parentEventAidAlias={el.parentEvent.config?.aidAlias}
                            isVideoOpen={isVideoOpen}
                            onVideoToggle={onVideoToggle}
                        />
                    ))}
                </>
            );
        }

        if (typeof el.subEvent.embeddedPDFList !== 'undefined') {
            let language = 'English';
            if (typeof student.writtenLangPref !== 'undefined') {
                language = student.writtenLangPref;
            }

            const embeddedPDF = (v: any) => {
                let embeddedLink: string | undefined;
                let englishOnlyNote: string | null = null;

                if (typeof v[language] !== 'undefined') {
                    embeddedLink = v[language];
                } else {
                    if (language != 'English') {
                        if (typeof v['English'] !== 'undefined') {
                            embeddedLink = v['English'];
                            const videoLangNote = promptLookup('videoLanguageNotAvailable');
                            // Fallback to generic message if videoLanguageNotAvailable doesn't exist
                            if (videoLangNote.includes('-unknown')) {
                                // Use a generic message for videos instead of email-specific message
                                const emailLangNote = promptLookup('emailLanguageNotAvailable');
                                if (emailLangNote.includes('-unknown')) {
                                    // If even emailLanguageNotAvailable doesn't exist, use a hardcoded generic message
                                    englishOnlyNote = 'This video is unavailable in your language. Displaying English instead.';
                                } else {
                                    // Replace "email" with "video" in the message
                                    englishOnlyNote = emailLangNote.replace(/email/gi, 'video');
                                }
                            } else {
                                englishOnlyNote = videoLangNote;
                            }
                        }
                    }
                }

                if (embeddedLink) {
                    return (
                        <EmbeddedPdfViewer
                            fileUrl={embeddedLink}
                            englishOnlyNote={englishOnlyNote}
                        />
                    );
                }
            };

            return (
                <>
                    {el.subEvent.embeddedPDFList.map((pdf: any) => embeddedPDF(pdf))}
                </>
            );
        }

        if (typeof el.subEvent.mediaLink !== 'undefined') {
            return (
                <>
                    <div dangerouslySetInnerHTML={promptLookupHTMLWithArgs('mediaAccess', el.mediaLink)} />
                </>
            );
        }

        return (
            <>
                Error: Media Link for on deck video is undefined.
            </>
        );
    };

    const mediaElementWrapper = (el: any) => {
        // Control rows render unconditionally; content rows render only while their
        // section is open (displayControl is keyed by the content row's tag).
        if (!CONTROL_TAGS.has(el.tag)) {
            if (!displayControl[el.tag]) {
                return null;
            }
        }

        const conditionalIntroduction = () => {
            let promptName;
            if (el.offeringCompleteAID && (el.offeringCompleteAID !== el.parentEvent.aid)) {
                promptName = 'DashboardIntroductionCompanion';
            } else {
                promptName = 'DashboardIntroduction';
            }

            promptName = el.subEventName + promptName;

            let introductionText = promptLookupAIDSpecific(el.parentEvent.aid, el.parentEvent.config.aidAlias, promptName);
            if (introductionText.includes('unknown')) {
                return null;
            }

            if (introductionText.includes('||id||')) {
                introductionText = introductionText.replace("||id||", pid as string);
            }

            return (
                <>
                    <div dangerouslySetInnerHTML={{ __html: introductionText }} />
                </>
            );
        };

        const conditionalDescription = () => {
            const descriptionText = promptLookupDescription(el.parentEvent.aid + '-' + el.subEventName);
            if (descriptionText === null) {
                return null;
            }
            return (
                <div className="text-gray-300 text-sm">
                    <div dangerouslySetInnerHTML={descriptionText} />
                </div>
            );
        };

        const eventDate = () => {
            if (el.tag === 'liturgy') {
                return null;
            }
            return (
                <>
                    {el.date}
                    <br></br>
                </>
            );
        };

        const subEventName = () => {
            if (el.subEventDisplayName === null) {
                return null;
            }
            return (
                <>
                    <br></br>
                    ({el.subEventDisplayName})
                </>
            );
        };

        const onControlClick = () => {
            // Special handling for mantra control
            if (el.control === 'mantra') {
                setShowMantraCount(true);
                return;
            }

            // Year controls (video and audio) and showcase controls are sub-controls:
            // clicking one must not collapse the section it lives in.
            const isSubControl = (controlKey: string) =>
                controlKey.startsWith('video-year-')
                || controlKey.startsWith('audio-year-')
                || controlKey.endsWith('-showcase');

            if (isSubControl(el.control)) {
                // For sub-controls, only close other sub-controls
                // but keep the main video/audio control open
                Object.keys(displayControl).forEach(controlKey => {
                    if (isSubControl(controlKey) && controlKey !== el.control) {
                        displayControl[controlKey] = false;
                    }
                });
            } else {
                // For main controls, close all other main controls
                Object.keys(displayControl).forEach(controlKey => {
                    if (!isSubControl(controlKey) && controlKey !== el.control) {
                        displayControl[controlKey] = false;
                    }
                });
            }

            // Toggle the clicked control
            displayControl[el.control] = !displayControl[el.control];
            forceRender();
        };

        if (CONTROL_TAGS.has(el.tag)) {
            const LiturgiesIntro = () => {
                if (!displayControl['liturgy'] || el.control !== 'liturgy' || liturgyList.length === 1) {
                    return null;
                }
                return (
                    <div className="mb-4">
                        <div dangerouslySetInnerHTML={promptLookupHTML('liturgiesIntro')} />
                    </div>
                );
            };

            const ShowcaseIntro = () => {
                if (el.key !== 'showcase' || !displayControl[el.parentEvent.aid + '-showcase']) {
                    return null;
                }
                return (
                    <div className="mb-4">
                        <div dangerouslySetInnerHTML={promptLookupHTML(el.parentEvent.showcaseIntro)} />
                    </div>
                );
            };

            if (SUB_CONTROL_TAGS.has(el.tag)) {
                const bgColorClass = el.bg === 'primary' ? 'bg-blue-600' : el.bg === 'gray' ? 'bg-gray-700' : 'bg-gray-700';
                const borderColorClass = el.bg === 'primary' ? 'border-blue-500' : el.bg === 'gray' ? 'border-gray-600' : 'border-gray-600';
                const hoverBgClass = el.bg === 'primary' ? 'hover:bg-blue-700' : el.bg === 'gray' ? 'hover:bg-gray-600' : 'hover:bg-gray-600';

                return (
                    <>
                        <div
                            className={`cursor-pointer ${bgColorClass} border ${borderColorClass} text-white rounded-lg p-4 mb-4 transition-all duration-200 ${hoverBgClass} hover:shadow-lg ${el.indent ? `ml-${el.indent}` : ''}`}
                            onClick={onControlClick}
                        >
                            <div className="flex items-center space-x-2">
                                <FontAwesomeIcon icon={displayControl[el.control] ? faMinus : faPlus} className="text-lg" />
                                <h3 className="text-lg font-semibold">{promptLookup(el.eventname)}</h3>
                            </div>
                        </div>
                    </>
                );
            }

            const bgColorClass = el.bg === 'primary' ? 'bg-blue-600' : 'bg-gray-700';
            const borderColorClass = el.bg === 'primary' ? 'border-blue-500' : 'border-gray-600';

            return (
                <>
                    <div
                        className={`cursor-pointer ${bgColorClass} border ${borderColorClass} text-white rounded-lg p-4 mb-4 transition-all duration-200 hover:shadow-lg ${el.indent ? `ml-${el.indent}` : ''}`}
                        onClick={onControlClick}
                    >
                        <div className="flex items-center space-x-2">
                            <FontAwesomeIcon icon={displayControl[el.control] ? faMinus : faPlus} className="text-lg" />
                            <h3 className="text-lg font-semibold">{promptLookup(el.eventname)}</h3>
                        </div>
                    </div>
                    {LiturgiesIntro()}
                    {ShowcaseIntro()}
                </>
            );
        }

        // Handle offering completion check
        let offeringComplete = false;
        let offeringCompleteAID = false;

        if (el.parentEvent.config.eligibleOnlyMediaAccess) {
            offeringComplete = true;
            offeringCompleteAID = el.parentEvent.aid;
        } else {
            if (typeof student.programs[el.parentEvent.aid] !== 'undefined' &&
                typeof student.programs[el.parentEvent.aid].offeringHistory !== 'undefined') {
                if (el.parentEvent.config.offeringPresentation !== 'installments') {
                    if (typeof student.programs[el.parentEvent.aid].offeringHistory[el.subEventName] !== 'undefined') {
                        offeringComplete = true;
                        offeringCompleteAID = el.parentEvent.aid;
                    }
                } else {
                    // Installments record payments under retreat.installments, not retreat.offeringSKU
                    if (subeventHasOfferingActivity(student.programs[el.parentEvent.aid].offeringHistory.retreat)) {
                        offeringComplete = true;
                        offeringCompleteAID = el.parentEvent.aid;
                    }
                }
            }
        }

        if (!offeringComplete) {
            if (typeof el.subEvent.offeringCompanionAID !== 'undefined' &&
                typeof el.subEvent.offeringCompanionSubEvent !== 'undefined') {
                if (typeof student.programs[el.subEvent.offeringCompanionAID] !== 'undefined') {
                    if (typeof student.programs[el.subEvent.offeringCompanionAID].offeringHistory !== 'undefined') {
                        if (typeof student.programs[el.subEvent.offeringCompanionAID].offeringHistory[el.subEvent.offeringCompanionSubEvent] !== 'undefined') {
                            offeringComplete = true;
                            offeringCompleteAID = el.subEvent.offeringCompanionAID;
                        }
                    }
                }
            }
        }

        el.offeringComplete = offeringComplete;
        el.offeringCompleteAID = offeringCompleteAID;

        return (
            <>
                <div className="bg-gray-900 border border-gray-700 text-white rounded-lg overflow-hidden mb-6 shadow-lg">
                    <div className="p-6">
                        {el?.parentEvent?.config?.eventImage ? (
                            <div className="mb-4">
                                <img
                                    src={el.parentEvent.config.eventImage}
                                    alt=""
                                    className="w-full max-h-64 object-cover rounded-md border border-gray-700"
                                    loading="lazy"
                                    decoding="async"
                                />
                            </div>
                        ) : null}
                        <h3 className="text-xl font-semibold mb-4">
                            {eventDate()}{el.eventname}{subEventName()}
                        </h3>
                        <div className="mb-4">
                            {conditionalIntroduction()}
                        </div>
                        <div className="mb-4">
                            {mediaElement(el)}
                        </div>
                    </div>
                    {conditionalDescription() && (
                        <div className="px-6 pb-4">
                            {conditionalDescription()}
                        </div>
                    )}
                    <div className="px-6 py-4 bg-gray-800 border-t border-gray-700">
                        <div dangerouslySetInnerHTML={promptLookupHTMLWithArgs('emailForEvent', el.parentEvent.coordEmail, el.parentEvent.coordEmail)} />
                    </div>
                </div>
            </>
        );
    };

    const Schedule = (el: any) => {
        if (!displayControl[el.control]) {
            return null;
        }
        return (
            <>
                <div className="schedule-content" dangerouslySetInnerHTML={promptLookupHTML(el.contentPrompt)} />
            </>
        );
    };

    const displayVideoList = (list: any[]) => {
        return (
            <>
                {list.map((el) => (
                    <React.Fragment key={el.key}>{mediaElementWrapper(el)}</React.Fragment>
                ))}
            </>
        );
    };

    const VideoControlWithYears = () => {
        const mainVideoControl = videoList.find(el => el.control === 'video');
        if (!mainVideoControl) return null;

        // Create year-specific controls dynamically
        const yearControls = Object.keys(videoListByYear)
            .sort((a, b) => parseInt(b) - parseInt(a)) // Sort in reverse year order (newest first)
            .map(year => ({
                key: `video-year-${year}`,
                eventname: `controlTitleVideos${year}`,
                tag: 'control-video',
                control: `video-year-${year}`,
                subEventDisplayName: null,
                date: '2222-22-22',
                complete: true,
                bg: 'gray',
                indent: 16,
                year: year
            }));

        return (
            <>
                {mediaElementWrapper(mainVideoControl)}
                {displayControl['video'] && (
                    <>
                        {showcaseMasterList.map((showcaseList, index) => (
                            <React.Fragment key={showcaseList[0]?.key ?? `showcase-${index}`}>
                                {displayVideoList(showcaseList)}
                            </React.Fragment>
                        ))}
                        {yearControls.map((yearControl) => (
                            <div key={yearControl.key}>
                                {mediaElementWrapper(yearControl)}
                                {displayControl[yearControl.control] && (
                                    <div className="ml-8">
                                        {displayVideoList(videoListByYear[yearControl.year])}
                                    </div>
                                )}
                            </div>
                        ))}
                    </>
                )}
            </>
        );
    };

    const AudioControlWithYears = () => {
        const mainAudioControl = audioList.find(el => el.control === 'audio');
        if (!mainAudioControl) return null;
        // No audio anywhere this student can reach: do not show an empty section.
        if (Object.keys(audioListByYear).length === 0) return null;

        const yearControls = Object.keys(audioListByYear)
            .sort((a, b) => parseInt(b) - parseInt(a)) // newest year first
            .map(year => ({
                key: `audio-year-${year}`,
                eventname: `controlTitleAudio${year}`,
                tag: 'control-audio',
                control: `audio-year-${year}`,
                subEventDisplayName: null,
                date: '2222-22-22',
                complete: true,
                bg: 'gray',
                indent: 16,
                year: year
            }));

        return (
            <>
                {mediaElementWrapper(mainAudioControl)}
                {displayControl['audio'] && (
                    <>
                        {yearControls.map((yearControl) => (
                            <div key={yearControl.key}>
                                {mediaElementWrapper(yearControl)}
                                {displayControl[yearControl.control] && (
                                    <div className="ml-8">
                                        {displayVideoList(audioListByYear[yearControl.year])}
                                    </div>
                                )}
                            </div>
                        ))}
                    </>
                )}
            </>
        );
    };

    const MediaList = () => {

        return (
            <>
                {eventList.map((el) => (
                    <React.Fragment key={el.key}>{mediaElementWrapper(el)}</React.Fragment>
                ))}
                {liturgyList.length > 1
                    ? liturgyList.map((el) => (
                        <React.Fragment key={el.key}>{mediaElementWrapper(el)}</React.Fragment>
                    ))
                    : null}
                <VideoControlWithYears />
                <AudioControlWithYears />
                {scheduleList.map((el) => (
                    <React.Fragment key={el.key}>
                        {mediaElementWrapper(el)}
                        {Schedule(el)}
                    </React.Fragment>
                ))}
                {showMantraControl && mantraList[0] && mediaElementWrapper(mantraList[0])}
            </>
        );
    };

    const EMailPreferences = () => {
        const [videoNotify, setVideoNotify] = useState(true);
        const [offering, setOffering] = useState(true);
        const [localPractice, setLocalPractice] = useState(false);

        // Update state when student data changes
        useEffect(() => {
            if (student.emailPreferences) {
                setVideoNotify(student.emailPreferences.videoNotify ?? true);
                setOffering(student.emailPreferences.offering ?? true);
                setLocalPractice(student.emailPreferences.localPractice ?? false);
            }
        }, [student.emailPreferences]);

        const updateStudentField = async (studentId: string, fieldName: string, fieldValue: any) => {
            try {
                await updateTableItem('students', studentId, fieldName, fieldValue, pid as string, hash as string);
                toast.success('Email preference updated successfully');
                return true;
            } catch (error) {
                console.error('Error updating email preference:', error);
                toast.error('Failed to update email preference');
                return false;
            }
        };

        const handleEMailPreferences = async (e: React.ChangeEvent<HTMLInputElement>) => {
            if (!student.emailPreferences) {
                student.emailPreferences = {};
            }
            const fieldName = `emailPreferences.${e.target.name}`;
            const fieldValue = e.target.checked;

            // Update the local state immediately for responsive UI
            student.emailPreferences[e.target.name] = fieldValue;

            // Update the state variables
            if (e.target.name === 'videoNotify') {
                setVideoNotify(fieldValue);
            } else if (e.target.name === 'offering') {
                setOffering(fieldValue);
            } else if (e.target.name === 'localPractice') {
                setLocalPractice(fieldValue);
            }

            // Update the database
            await updateStudentField(pid as string, fieldName, fieldValue);
        };

        return (
            <div className="bg-black/50 border border-white/20 rounded-lg p-6 mb-6">
                <div className="mb-4" dangerouslySetInnerHTML={promptLookupHTML('emailPreferences')} />
                <div className="space-y-3">
                    <label className="flex items-center space-x-3 cursor-pointer">
                        <input
                            type="checkbox"
                            checked={videoNotify}
                            onChange={handleEMailPreferences}
                            name="videoNotify"
                            className="w-4 h-4 text-yellow-500 bg-black border-white/30 rounded focus:ring-yellow-500 focus:ring-2"
                        />
                        <span className="text-white">{promptLookup("emailPreferencesVideoNotify")}</span>
                    </label>
                    <label className="flex items-center space-x-3 cursor-pointer">
                        <input
                            type="checkbox"
                            checked={offering}
                            onChange={handleEMailPreferences}
                            name="offering"
                            className="w-4 h-4 text-yellow-500 bg-black border-white/30 rounded focus:ring-yellow-500 focus:ring-2"
                        />
                        <span className="text-white">{promptLookup("emailPreferencesOffering")}</span>
                    </label>
                    <label className="flex items-center space-x-3 cursor-pointer">
                        <input
                            type="checkbox"
                            checked={localPractice}
                            onChange={handleEMailPreferences}
                            name="localPractice"
                            className="w-4 h-4 text-yellow-500 bg-black border-white/30 rounded focus:ring-yellow-500 focus:ring-2"
                        />
                        <span className="text-white">{promptLookup("emailPreferencesLocalPractice")}</span>
                    </label>
                </div>
            </div>
        );
    };

    const mediaDashboard = () => (
        <>
            <div className="mb-6">
                <div className="flex items-center justify-between mb-2">
                    <div className="text-2xl font-bold text-white">{name}</div>
                    <div className="text-lg font-semibold text-gray-300">{email}</div>
                </div>
                <div className="space-y-2 text-gray-300">
                    <div dangerouslySetInnerHTML={promptLookupHTML('msg3')} />
                </div>
            </div>
            <MediaList />
            <EMailPreferences />
            <div className="bg-black/50 border border-white/20 rounded-lg p-6 mb-6">
                <div className="mb-4">
                    <KMStatus />
                </div>
                <div className="space-y-2 text-gray-300">
                    <div dangerouslySetInnerHTML={promptLookupHTML('msg0')} />
                    <div dangerouslySetInnerHTML={promptLookupHTML('msg1')} />
                    <div dangerouslySetInnerHTML={promptLookupHTML('msg2')} />
                </div>
            </div>
        </>
    );

    if (!loaded) {
        return (
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                <div className="sticky top-0 z-50 w-full pt-3">
                    <div className="w-full bg-gray-900 border border-gray-700 text-white rounded-lg overflow-hidden p-4 mb-4 flex items-center justify-between shadow-lg">
                        <div className="flex items-center">
                            <div className="text-xl font-bold" id="load-status">{loadStatus}</div>
                        </div>
                    </div>
                </div>
                {error && (
                    <div className="bg-red-900/20 border border-red-500/30 text-red-300 p-4 rounded-lg mt-4">
                        <strong>Error Details:</strong><br />
                        {error}
                    </div>
                )}
            </div>
        );
    }

    return (
        <>
            {showMantraCount ? (
                <MantraCount
                    studentId={student.id || pid as string}
                    pid={pid as string}
                    hash={hash as string}
                    student={student}
                    onClose={() => setShowMantraCount(false)}
                />
            ) : (
                <>
                    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                        <TopNavBar
                            title={promptLookup('title')}
                            pid={pid as string}
                            hash={hash as string}
                        />
                        {mediaDashboard()}
                    </div>
                    <div className="mb-8"></div>
                </>
            )}
        </>
    );
};

const Home = () => {
    return (
        <LanguageProvider>
            <HomeContent />
        </LanguageProvider>
    );
};

export default Home; 