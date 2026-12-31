import React, { useState, useEffect, useCallback } from 'react';
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
    faGlobe,
    faPlus,
    faMinus,
    faUser,
    faCheck,
    faArrowLeft,
} from "@fortawesome/free-solid-svg-icons";
import { toast } from 'react-toastify';
import {
    updateTableItem,
    getAllTableItems,
    putTableItem,
    getMantraCombinedTotals,
    getMantraPersonalCounts,
    TopNavBar,
    useLanguage,
    promptLookup,
    promptLookupHTMLWithArgs,
    checkEligibility
} from 'sharedFrontend';

interface MantraConfig {
    id: string;
    displayNamePrompt: string;
    descriptionPrompt?: string;
    bgColor: string;
    borderColor: string;
    displayOrder: number;
    isActive: boolean;
    incrementAmount: number;
    displayPool?: string;
    writeEnablePool?: string;
    group?: string;
    createdAt: string;
    updatedAt: string;
}

interface MantraCounts {
    [mantraId: string]: number;
}

/**
 * What a practitioner's records on the legacy counting site contribute to their displayed figure.
 * 'max' covers records that share a history with the dashboard record (seeded from them during the
 * port), so the larger of the two stands rather than both. 'sum' covers records with no shared
 * history -- typically a second account opened on the old site -- which simply add.
 */
interface LegacyContribution {
    max: MantraCounts;
    sum: MantraCounts;
}

interface GlobalMantraCounts {
    distinctCountries: string[];
    count: number;
}

interface MantraCountProps {
    studentId: string;
    pid: string;
    hash: string;
    student: any; // Student object to access country and other fields
    onClose: () => void;
}

const MantraCount: React.FC<MantraCountProps> = ({ studentId, pid, hash, student, onClose }) => {
    const { currentLanguage } = useLanguage();

    // Personal counts (editable)
    const [personalCounts, setPersonalCounts] = useState<MantraCounts>({});

    // Shadow values for comparison
    const [shadowCounts, setShadowCounts] = useState<MantraCounts>({});

    // Original loaded values (for decrement limits)
    const [originalCounts, setOriginalCounts] = useState<MantraCounts>({});

    // Accumulations still held on the legacy counting site. Kept apart from personalCounts because
    // personalCounts is what gets saved: storing the combined figure would make a 'sum' record add
    // itself again on the next load.
    const [legacy, setLegacy] = useState<LegacyContribution>({ max: {}, sum: {} });

    // Global counts (read-only)
    const [globalCounts, setGlobalCounts] = useState<GlobalMantraCounts>({
        distinctCountries: [],
        count: 0
    });

    // Original global counts (for real-time updates)
    const [originalGlobalCounts, setOriginalGlobalCounts] = useState<{ [mantraId: string]: number }>({});

    // Mantra configurations
    const [mantraConfigs, setMantraConfigs] = useState<MantraConfig[]>([]);

    // Pools for eligibility checking
    const [pools, setPools] = useState<any[]>([]);

    // Pending "add this many" entry per mantra card
    const [addAmounts, setAddAmounts] = useState<{ [mantraId: string]: string }>({});

    // Loading states
    const [isLoading, setIsLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Check if there are unsaved changes
    const hasUnsavedChanges = useCallback(() => {
        const activeMantraIds = mantraConfigs
            .filter(config => config.isActive)
            .map(config => config.id);

        return activeMantraIds.some(mantraId =>
            personalCounts[mantraId] !== shadowCounts[mantraId]
        );
    }, [personalCounts, shadowCounts, mantraConfigs]);

    // The figure a practitioner sees: their dashboard count combined with whatever the legacy site
    // still holds for them. Recomputed from the raw count rather than carried as an offset, because
    // a 'max' record stops contributing the moment the dashboard count passes it.
    const combined = useCallback((counts: MantraCounts, mantraId: string): number => {
        return Math.max(counts[mantraId] || 0, legacy.max[mantraId] || 0) + (legacy.sum[mantraId] || 0);
    }, [legacy]);

    // Format numbers with commas
    const formatNumber = (num: number): string => {
        return num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    };

    // Group mantra configs by their group field
    const groupMantraConfigs = (configs: MantraConfig[]): { [groupName: string]: MantraConfig[] } => {
        const groups: { [groupName: string]: MantraConfig[] } = {};

        configs.forEach(config => {
            const groupName = config.group || 'default';
            if (!groups[groupName]) {
                groups[groupName] = [];
            }
            groups[groupName].push(config);
        });

        // Sort configs within each group by displayOrder
        Object.keys(groups).forEach(groupName => {
            groups[groupName].sort((a, b) => a.displayOrder - b.displayOrder);
        });

        return groups;
    };

    // Check if a mantra is writable based on writeEnablePool
    const isMantraWritable = (config: MantraConfig): boolean => {
        // If no writeEnablePool specified, allow writing
        if (!config.writeEnablePool) return true;

        // If pools are not loaded yet, assume not writable
        if (pools.length === 0) return false;

        // Check eligibility for write access
        return checkEligibility(config.writeEnablePool, student, 'mantra-count', pools);
    };



    // Fetch personal mantra counts, combined with anything still held on the legacy counting site.
    // The endpoint returns the dashboard record's own numbers separately from the legacy
    // contribution; only the former is ever written back.
    const fetchPersonalMantraCount = useCallback(async () => {
        try {
            const result = await getMantraPersonalCounts(pid, hash);

            if (result && typeof result === 'object' && 'redirected' in result) {
                setError('Authentication required');
                return;
            }

            setLegacy({
                max: (result && result.legacy && result.legacy.max) || {},
                sum: (result && result.legacy && result.legacy.sum) || {}
            });

            if (result && result.base && Object.keys(result.base).length > 0) {
                setPersonalCounts(result.base);
                setShadowCounts(result.base); // Set shadow values
                setOriginalCounts(result.base); // Set original values for decrement limits
            } else {
                // Create new record if none exists
                const initialCounts: MantraCounts = {};

                // Initialize counts for all active mantras
                mantraConfigs.forEach(config => {
                    initialCounts[config.id] = 0;
                });

                const newRecord = {
                    id: studentId,
                    counts: initialCounts,
                    country: student.country || 'Unknown',
                    lastUpdatedAt: new Date().toISOString(),
                    createdAt: new Date().toISOString()
                };

                try {
                    await putTableItem('mantra-count', studentId, newRecord, pid, hash);
                    console.log('Created new mantra count record for student:', studentId);
                } catch (createErr: any) {
                    console.error('Error creating new mantra count record:', createErr);
                    // Continue with local state even if creation fails
                }

                setPersonalCounts(initialCounts);
                setShadowCounts(initialCounts);
                setOriginalCounts(initialCounts); // Set original values for new records
            }
        } catch (err: any) {
            console.error('Error fetching personal mantra counts:', err);
            setError(promptLookup('mantraCountErrorLoadPersonal'));
        }
    }, [studentId, pid, hash, student.country, mantraConfigs]);

    // Fetch community mantra totals. These combine both counting systems and are de-duplicated
    // server-side: the join needs a curated map, and the legacy records carry names and addresses
    // that have no business reaching a browser.
    const getGlobalMantraCounts = useCallback(async () => {
        try {
            const result = await getMantraCombinedTotals(pid, hash);

            if (result && typeof result === 'object' && 'redirected' in result) {
                setError('Authentication required');
                return;
            }

            if (result && result.counts) {
                setGlobalCounts({
                    distinctCountries: result.distinctCountries || [],
                    count: result.participants || 0
                });
                setOriginalGlobalCounts(result.counts);
            }
        } catch (err: any) {
            console.error('Error fetching global mantra counts:', err);
            setError(promptLookup('mantraCountErrorLoadGlobal'));
        }
    }, [pid, hash]);

    // Update personal mantra counts
    const updatePersonalMantraCount = useCallback(async () => {
        setIsSaving(true);
        try {
            // Update each attribute individually. The update endpoint builds a
            // `SET #fieldName = :fieldValue` expression, so `fieldName` must name a
            // non-key attribute -- passing the partition key ('id') makes DynamoDB
            // reject the whole write.
            const updates: Array<[string, any]> = [
                ['counts', personalCounts],
                ['country', student.country || 'Unknown'],
                ['lastUpdatedAt', new Date().toISOString()]
            ];

            for (const [fieldName, fieldValue] of updates) {
                const result = await updateTableItem('mantra-count', studentId, fieldName, fieldValue, pid, hash);

                if (result && typeof result === 'object' && 'redirected' in result) {
                    setError('Authentication required');
                    return;
                }
            }

            // The saved values become the new baseline: the unsaved-change shadow,
            // the decrement floor, and the community totals all move up together so
            // this session's additions are not counted a second time.
            setOriginalGlobalCounts(prev => {
                const next = { ...prev };
                Object.keys(personalCounts).forEach(mantraId => {
                    const delta = combined(personalCounts, mantraId) - combined(originalCounts, mantraId);
                    next[mantraId] = (next[mantraId] || 0) + delta;
                });
                return next;
            });
            setShadowCounts(personalCounts);
            setOriginalCounts(personalCounts);

            toast.success(promptLookup('mantraCountSaveSuccess'));
            onClose();
        } catch (err: any) {
            console.error('Error updating personal mantra counts:', err);
            setError(promptLookup('mantraCountErrorSave'));
            toast.error(promptLookup('mantraCountErrorSave'));
        } finally {
            setIsSaving(false);
        }
    }, [personalCounts, originalCounts, combined, studentId, student.country, pid, hash, onClose]);

    // Handle count increment/decrement
    const handleCountChange = useCallback((mantraId: string, increment: number) => {
        setPersonalCounts(prev => {
            const newValue = (prev[mantraId] || 0) + increment;
            const originalValue = originalCounts[mantraId] || 0;

            // Prevent going below original loaded value
            if (increment < 0 && newValue < originalValue) {
                toast.error(promptLookup('mantraCountCannotDecrement')
                    .replace('{value}', formatNumber(combined(originalCounts, mantraId))));
                return prev;
            }

            return {
                ...prev,
                [mantraId]: newValue
            };
        });

    }, [originalCounts, combined]);

    // Community total as shown to this practitioner: the saved community total
    // plus whatever they have added in this session but not yet saved. Derived
    // rather than stored so it cannot drift out of step with personalCounts.
    const displayedGlobalCount = useCallback((mantraId: string): number => {
        const savedGlobal = originalGlobalCounts[mantraId] || 0;
        // The stored community total already contains this practitioner's combined figure, so what
        // this session adds is the movement in that combined figure, not in the raw count.
        const unsaved = combined(personalCounts, mantraId) - combined(originalCounts, mantraId);
        return savedGlobal + unsaved;
    }, [originalGlobalCounts, personalCounts, originalCounts, combined]);

    // Add an explicit amount typed into a card's entry field
    const handleAddAmount = useCallback((mantraId: string) => {
        const raw = (addAmounts[mantraId] || '').trim();
        const amount = Number(raw);

        if (raw === '' || !Number.isInteger(amount) || amount <= 0) {
            toast.error(promptLookup('mantraCountAddInvalid'));
            return;
        }

        handleCountChange(mantraId, amount);
        setAddAmounts(prev => ({ ...prev, [mantraId]: '' }));
    }, [addAmounts, handleCountChange]);

    // Load data on component mount
    useEffect(() => {
        const loadData = async () => {
            setIsLoading(true);
            setError(null);

            try {
                // First load pools
                const poolsResult = await getAllTableItems('pools', pid, hash);
                if (poolsResult && typeof poolsResult === 'object' && 'redirected' in poolsResult) {
                    setError('Authentication required');
                    return;
                }
                const currentPools = Array.isArray(poolsResult) ? poolsResult : [];
                setPools(currentPools);

                // Then load mantra configs with eligibility checking
                const configResult = await getAllTableItems('mantra-config', pid, hash);
                if (configResult && typeof configResult === 'object' && 'redirected' in configResult) {
                    setError('Authentication required');
                    return;
                }

                if (Array.isArray(configResult)) {
                    // Filter active mantras, check eligibility, and sort by display order
                    const activeConfigs = configResult
                        .filter((config: MantraConfig) => {
                            // Check if mantra is active
                            if (!config.isActive) return false;

                            // Check eligibility if displayPool is specified
                            if (config.displayPool && currentPools.length > 0) {
                                return checkEligibility(config.displayPool, student, 'mantra-count', currentPools);
                            }

                            // If no displayPool specified, show the mantra
                            return true;
                        })
                        .sort((a: MantraConfig, b: MantraConfig) => a.displayOrder - b.displayOrder);

                    setMantraConfigs(activeConfigs);
                }
            } catch (err) {
                console.error('Error loading data:', err);
                setError('Failed to load data');
            } finally {
                setIsLoading(false);
            }
        };

        if (studentId) {
            loadData();
        }
    }, [studentId, pid, hash, student]);

    // Load personal and global counts after configs are loaded
    useEffect(() => {
        if (mantraConfigs.length > 0) {
            Promise.all([
                fetchPersonalMantraCount(),
                getGlobalMantraCounts()
            ]).catch(err => {
                console.error('Error loading mantra data:', err);
                setError('Failed to load mantra data');
            });
        }
    }, [mantraConfigs, fetchPersonalMantraCount, getGlobalMantraCounts]);

    // Handle unsaved changes warning
    const handleClose = useCallback(() => {
        if (hasUnsavedChanges()) {
            if (window.confirm(promptLookup('mantraCountUnsavedChangesConfirm'))) {
                setPersonalCounts(shadowCounts);
                onClose();
            }
        } else {
            onClose();
        }
    }, [hasUnsavedChanges, shadowCounts, onClose, currentLanguage]);

    if (isLoading) {
        return (
            <div className="min-h-screen bg-gray-900 text-white">
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                    <TopNavBar title={promptLookup('title')} />
                    <div className="flex items-center justify-center min-h-[calc(100vh-120px)]">
                        <div className="text-white text-xl">{promptLookup('mantraCountLoading')}</div>
                    </div>
                </div>
            </div>
        );
    }

    if (error) {
        return (
            <div className="min-h-screen bg-gray-900 text-white">
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                    <TopNavBar title={promptLookup('title')} />
                    <div className="flex items-center justify-center min-h-[calc(100vh-120px)]">
                        <div className="text-red-400 text-xl">{error}</div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-gray-900 text-white">
            {/* Ensure Tailwind includes color classes */}
            <div className="hidden bg-blue-600 bg-green-600 bg-purple-600 bg-red-600 bg-orange-600 border-blue-500 border-green-500 border-purple-500 border-red-500 border-orange-500"></div>
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pb-8">
                <TopNavBar title={promptLookup('controlTitleMantraCounter')} />
                {/* Header */}
                <div className="text-center mb-8">
                    <p className="text-gray-300 mb-2">
                        <div dangerouslySetInnerHTML={promptLookupHTMLWithArgs('mantraCountCommunity', formatNumber(globalCounts.count), '')} />
                    </p>
                    <p className="text-gray-400 text-sm">
                        {globalCounts.distinctCountries.join(', ')}
                    </p>
                </div>

                {/* Mantra Groups */}
                <div className="space-y-8 mb-8">
                    {Object.entries(groupMantraConfigs(mantraConfigs)).map(([groupName, groupConfigs]) => (
                        <div key={groupName} className="border-2 border-gray-600 rounded-lg p-6">
                            {/* Group Description */}
                            {groupName !== 'default' && (
                                <div className="mb-6 text-center">
                                    <h2 className="text-xl font-bold text-white mb-2">
                                        <div dangerouslySetInnerHTML={promptLookupHTMLWithArgs(`mantraCountGroupTitle-${groupName}`, '', '')} />
                                    </h2>
                                    <div dangerouslySetInnerHTML={promptLookupHTMLWithArgs(`mantraCountGroupDescription-${groupName}`, '', '')} />
                                </div>
                            )}

                            {/* Mantra Cards Grid for this group */}
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-6">
                                {groupConfigs.map((config) => {
                                    const canDecrement =
                                        isMantraWritable(config) &&
                                        (personalCounts[config.id] || 0) > (originalCounts[config.id] || 0);
                                    const canIncrement = isMantraWritable(config);

                                    return (
                                    <div key={config.id} className={`${config.bgColor || 'bg-gray-800'} rounded-lg border-2 ${config.borderColor || 'border-gray-600'} p-4 pb-3 flex flex-col min-h-[16rem] overflow-hidden`}>
                                        {/* Title - Fixed height to ensure alignment */}
                                        <h3 className="font-bold text-lg mb-4 text-center min-h-[4rem] flex items-center justify-center leading-tight">
                                            {promptLookup(config.displayNamePrompt)}
                                        </h3>

                                        {/* Personal Count */}
                                        <div className="text-center mb-3">
                                            <div className="flex items-center justify-center">
                                                <FontAwesomeIcon icon={faUser} className="mr-2 text-lg" />
                                                <div className="text-2xl font-bold">
                                                    {formatNumber(combined(personalCounts, config.id))}
                                                </div>
                                            </div>
                                        </div>

                                        {/* Global Count */}
                                        <div className="text-center mb-4 flex-1">
                                            <div className="flex items-center justify-center">
                                                <FontAwesomeIcon icon={faGlobe} className="mr-2 text-lg" />
                                                <div className="text-2xl font-bold">
                                                    {formatNumber(displayedGlobalCount(config.id))}
                                                </div>
                                            </div>
                                        </div>

                                        {/* Controls */}
                                        <div className="mt-auto space-y-2">
                                            {/* Step buttons, labelled with the amount each click adds */}
                                            <div className={`grid gap-2 ${canDecrement ? 'grid-cols-2' : 'grid-cols-1'}`}>
                                                {canDecrement && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleCountChange(config.id, -config.incrementAmount)}
                                                        className="flex items-center justify-center gap-1 rounded-lg border border-white/30 bg-white/10 hover:bg-white/20 text-white py-2 px-2 font-semibold transition-colors"
                                                        title={`Subtract ${config.incrementAmount}`}
                                                    >
                                                        <FontAwesomeIcon icon={faMinus} className="text-xs" />
                                                        {formatNumber(config.incrementAmount)}
                                                    </button>
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={() => handleCountChange(config.id, config.incrementAmount)}
                                                    disabled={!canIncrement}
                                                    className={`flex items-center justify-center gap-1 rounded-lg border py-2 px-2 font-semibold transition-colors ${canIncrement
                                                        ? 'bg-white/10 hover:bg-white/20 text-white border-white/30'
                                                        : 'bg-gray-600 text-gray-400 border-gray-500 cursor-not-allowed'
                                                        }`}
                                                    title={canIncrement ? `Add ${config.incrementAmount}` : 'Write access not available'}
                                                >
                                                    <FontAwesomeIcon icon={faPlus} className="text-xs" />
                                                    {formatNumber(config.incrementAmount)}
                                                </button>
                                            </div>

                                            {/* Enter a larger amount directly rather than clicking repeatedly.
                                                Stacked rather than side by side so the placeholder gets the full
                                                card width: translated placeholders (e.g. Italian "Inserisci il
                                                conteggio") do not fit next to a translated Add button. */}
                                            {canIncrement && (
                                                <div className="grid grid-cols-1 gap-2">
                                                    <input
                                                        type="number"
                                                        inputMode="numeric"
                                                        min="1"
                                                        step="1"
                                                        value={addAmounts[config.id] || ''}
                                                        onChange={(e) => setAddAmounts(prev => ({ ...prev, [config.id]: e.target.value }))}
                                                        onKeyDown={(e) => {
                                                            if (e.key === 'Enter') {
                                                                e.preventDefault();
                                                                handleAddAmount(config.id);
                                                            }
                                                        }}
                                                        placeholder={promptLookup('mantraCountAddAmountPlaceholder')}
                                                        aria-label={promptLookup('mantraCountAddAmountPlaceholder')}
                                                        className="w-full rounded-lg border border-white/30 bg-black/30 text-white placeholder-white/50 placeholder:text-xs px-2 py-2 text-sm text-center focus:outline-none focus:border-white/60"
                                                    />
                                                    <button
                                                        type="button"
                                                        onClick={() => handleAddAmount(config.id)}
                                                        className="w-full rounded-lg border border-white/30 bg-white/10 hover:bg-white/20 text-white px-2 py-2 text-sm font-semibold transition-colors"
                                                    >
                                                        {promptLookup('mantraCountAddButton')}
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                    );
                                })}
                            </div>
                        </div>
                    ))}
                </div>

                {/* Action Buttons */}
                <div className="flex justify-between items-center">
                    <button
                        onClick={handleClose}
                        className="bg-gray-600 hover:bg-gray-700 text-white px-6 py-3 rounded-lg flex items-center transition-colors"
                    >
                        <FontAwesomeIcon icon={faArrowLeft} className="mr-2" />
                        {promptLookup('mantraCountBackToDashboard')}
                    </button>

                    {hasUnsavedChanges() && (
                        <button
                            onClick={updatePersonalMantraCount}
                            disabled={isSaving}
                            className="bg-green-600 hover:bg-green-700 disabled:bg-gray-500 text-white px-6 py-3 rounded-lg flex items-center transition-colors"
                        >
                            <FontAwesomeIcon icon={faCheck} className="mr-2" />
                            {isSaving ? promptLookup('mantraCountSaving') : promptLookup('mantraCountSaveAndExit')}
                        </button>
                    )}
                </div>

                {/* Unsaved Changes Indicator */}
                {hasUnsavedChanges() && (
                    <div className="mt-4 p-3 bg-yellow-600 bg-opacity-20 border border-yellow-500 rounded-lg">
                        <p className="text-yellow-300 text-sm">
                            {promptLookup('mantraCountUnsavedChanges')}
                        </p>
                    </div>
                )}
            </div>
        </div>
    );
};

export default MantraCount; 