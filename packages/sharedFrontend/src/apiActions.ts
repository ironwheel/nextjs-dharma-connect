/**
 * @file packages/sharedFrontend/src/apiActions.ts
 * @copyright Robert E. Taylor, Extropic Systems, 2025
 * @license MIT
 * @description Defines API actions for the application.
 */

import { api } from './httpClient';

// Configuration
const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || '/api';

// Types
export interface SQSMessageData {
    workOrderId: string;
    stepName: string;
    action: 'start' | 'stop';
}

export interface ProgressCallback {
    (count: number, chunkNumber: number, totalChunks?: number): void;
}

export interface WebSocketConnectionDetails {
    websocketUrl: string;
    token: string;
}

export interface ApiError {
    message: string;
    status?: number;
    details?: any;
}

export interface RedirectedResponse {
    redirected: true;
}

/**
 * @async
 * @function getTableItem
 * @description Retrieve a single item by id from a table.
 * @param {string} resource - The resource to retrieve the item from.
 * @param {string} id - The ID of the item to retrieve.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<any>} A promise that resolves to the item.
 */
export async function getTableItem(
    resource: string,
    id: string,
    pid: string,
    hash: string
): Promise<any> {
    try {
        const response = await api.get(`${API_BASE_URL}/table/${resource}/${id}`, pid, hash);

        if (response && response.redirected) {
            return { redirected: true };
        }

        return response;
    } catch (error: any) {
        console.error(`[API] getTableItem failed for ${resource}/${id}:`, error);
        throw new Error(error.message || 'Failed to get table item');
    }
}

/**
 * @async
 * @function getTableItemOrNull
 * @description Retrieve a single item by id from a table, or null if not found.
 * @param {string} resource - The resource to retrieve the item from.
 * @param {string} id - The ID of the item to retrieve.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<any | null>} A promise that resolves to the item or null.
 */
export async function getTableItemOrNull(
    resource: string,
    id: string,
    pid: string,
    hash: string
): Promise<any | null> {
    try {
        const response = await api.get(`${API_BASE_URL}/table/${resource}/${id}`, pid, hash);

        if (response && response.redirected) {
            console.log(`[API] getTableItemOrNull redirected for ${resource}/${id} - authentication required`);
            return { redirected: true };
        }

        return response;
    } catch (error: any) {
        // Check if it's a 404 error (item not found)
        if (error.status === 404) {
            console.log(`[API] getTableItemOrNull: ${resource}/${id} not found, returning null`);
            return null;
        }

        console.error(`[API] getTableItemOrNull failed for ${resource}/${id}:`, error);

        // Check if this is an authentication error and return redirected response
        if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
            console.log(`[API] getTableItemOrNull authentication failed for ${resource}/${id} - returning redirected response`);
            return { redirected: true };
        }

        throw new Error(error.message || 'Failed to get table item');
    }
}

/**
 * @async
 * @function batchGetTableItems
 * @description Retrieve multiple items by their IDs from a table.
 * @param {string} resource - The resource to retrieve the items from.
 * @param {string[]} ids - The IDs of the items to retrieve.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<any[] | RedirectedResponse>} A promise that resolves to an array of items.
 */
export async function batchGetTableItems(
    resource: string,
    ids: string[],
    pid: string,
    hash: string
): Promise<any[] | RedirectedResponse> {
    try {
        if (!Array.isArray(ids) || ids.length === 0) {
            return [];
        }

        const response = await api.post(`${API_BASE_URL}/table/${resource}/batch`, pid, hash, { ids });

        if (response && response.redirected) {
            console.log(`[API] batchGetTableItems redirected for ${resource} - authentication required`);
            return { redirected: true };
        }

        return response || [];
    } catch (error: any) {
        console.error(`[API] batchGetTableItems failed for ${resource}:`, error);

        // Check if this is an authentication error and return redirected response
        if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
            console.log(`[API] batchGetTableItems authentication failed for ${resource} - returning redirected response`);
            return { redirected: true };
        }

        throw new Error(error.message || 'Failed to batch get table items');
    }
}

/**
 * @async
 * @function getAllTableItems
 * @description Retrieve all items from a table (with chunked pagination).
 * @param {string} resource - The resource to retrieve the items from.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @param {ProgressCallback} onProgress - A callback function to report progress.
 * @returns {Promise<any[] | RedirectedResponse>} A promise that resolves to an array of items.
 */
export async function getAllTableItems(
    resource: string,
    pid: string,
    hash: string,
    onProgress?: ProgressCallback
): Promise<any[] | RedirectedResponse> {
    try {
        let accumulateItems: any[] = [];
        let lastEvaluatedKey = null;
        let chunkCount = 0;
        let totalChunks = 0;

        do {
            const response = await api.post(`${API_BASE_URL}/table/${resource}/chunked`, pid, hash, {
                limit: 100,
                lastEvaluatedKey: lastEvaluatedKey
            });

            if (response && response.redirected) {
                console.log(`[API] getAllTableItems redirected for ${resource} - authentication required`);
                return { redirected: true };
            }

            if (response && response.items) {
                accumulateItems = [...accumulateItems, ...response.items];
                chunkCount++;

                // Estimate total chunks based on first chunk size
                if (chunkCount === 1 && response.items.length === 100) {
                    // If first chunk is full, estimate there are more chunks
                    totalChunks = Math.ceil(accumulateItems.length / 100) + 1;
                } else if (chunkCount === 1) {
                    // If first chunk is not full, this might be the only chunk
                    totalChunks = 1;
                }

                if (onProgress) {
                    onProgress(accumulateItems.length, chunkCount, totalChunks);
                }
            }

            lastEvaluatedKey = response?.lastEvaluatedKey;
        } while (lastEvaluatedKey);

        return accumulateItems;
    } catch (error: any) {
        console.error(`[API] getAllTableItems failed for ${resource}:`, error);

        // Check if this is an authentication error and return redirected response
        if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
            console.log(`[API] getAllTableItems authentication failed for ${resource} - returning redirected response`);
            return { redirected: true };
        }

        throw new Error(error.message || 'Failed to get all table items');
    }
}

/**
 * @async
 * @function getAllTableItemsWithProjectionExpression
 * @description Retrieve all items from a table with a projection expression.
 * @param {string} resource - The resource to retrieve the items from.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @param {string} projectionExpression - The projection expression.
 * @param {Record<string, string>} expressionAttributeNames - The expression attribute names.
 * @param {ProgressCallback} onProgress - A callback function to report progress.
 * @returns {Promise<any[] | RedirectedResponse>} A promise that resolves to an array of items.
 */
export async function getAllTableItemsWithProjectionExpression(
    resource: string,
    pid: string,
    hash: string,
    projectionExpression: string,
    expressionAttributeNames?: Record<string, string>,
    onProgress?: ProgressCallback
): Promise<any[] | RedirectedResponse> {
    try {
        let accumulateItems: any[] = [];
        let lastEvaluatedKey = null;
        let chunkCount = 0;
        let totalChunks = 0;

        do {
            const response = await api.post(`${API_BASE_URL}/table/${resource}/chunked`, pid, hash, {
                limit: 100,
                lastEvaluatedKey: lastEvaluatedKey,
                projectionExpression: projectionExpression,
                ...(expressionAttributeNames && { expressionAttributeNames })
            });

            if (response && response.redirected) {
                console.log(`[API] getAllTableItemsWithProjectionExpression redirected for ${resource} - authentication required`);
                return { redirected: true };
            }

            if (response && response.items) {
                accumulateItems = [...accumulateItems, ...response.items];
                chunkCount++;

                // Estimate total chunks based on first chunk size
                if (chunkCount === 1 && response.items.length === 100) {
                    // If first chunk is full, estimate there are more chunks
                    totalChunks = Math.ceil(accumulateItems.length / 100) + 1;
                } else if (chunkCount === 1) {
                    // If first chunk is not full, this might be the only chunk
                    totalChunks = 1;
                }

                if (onProgress) {
                    onProgress(accumulateItems.length, chunkCount, totalChunks);
                }
            }

            lastEvaluatedKey = response?.lastEvaluatedKey;
        } while (lastEvaluatedKey);

        return accumulateItems;
    } catch (error: any) {
        console.error(`[API] getAllTableItemsWithProjectionExpression failed for ${resource}:`, error);

        // Check if this is an authentication error and return redirected response
        if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
            console.log(`[API] getAllTableItemsWithProjectionExpression authentication failed for ${resource} - returning redirected response`);
            return { redirected: true };
        }

        throw new Error(error.message || 'Failed to get all table items with projection');
    }
}

/**
 * @async
 * @function sendSQSMessage
 * @description Send a message to an SQS queue.
 * @param {SQSMessageData} messageData - The data for the message.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<{ success: boolean; messageId?: string } | RedirectedResponse>} A promise that resolves to an object indicating success and the message ID.
 */
export async function sendSQSMessage(
    messageData: SQSMessageData,
    pid: string,
    hash: string
): Promise<{ success: boolean; messageId?: string } | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/sqs/send`, pid, hash, messageData);

        if (response && response.redirected) {
            return { redirected: true };
        }

        return { success: true, messageId: response.messageId };
    } catch (error: any) {
        console.error('[API] sendSQSMessage failed:', error);
        throw new Error(error.message || 'Failed to send SQS message');
    }
}

/**
 * @async
 * @function getWebSocketConnection
 * @description Get the details for a WebSocket connection.
 * @param {string} resource - The resource to get the WebSocket connection for.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<WebSocketConnectionDetails | RedirectedResponse>} A promise that resolves to the WebSocket connection details.
 */
export async function getWebSocketConnection(
    resource: string,
    pid: string,
    hash: string
): Promise<WebSocketConnectionDetails | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/websocket/${resource}/connect`, pid, hash, {});

        if (response && response.redirected) {
            return { redirected: true };
        }

        if (!response.websocketUrl || !response.token) {
            throw new Error('Invalid WebSocket connection response');
        }

        return {
            websocketUrl: response.websocketUrl,
            token: response.token
        };
    } catch (error: any) {
        // Log the error for debugging but don't re-throw with additional context
        console.log(`[API] getWebSocketConnection failed for ${resource}:`, error.message);

        // Re-throw the original error to preserve the exact error message from the backend
        throw error;
    }
}

/**
 * @async
 * @function getWebSocketConnectionNoToken
 * @description Get the details for a WebSocket connection without a token.
 * @param {string} resource - The resource to get the WebSocket connection for.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<WebSocketConnectionDetails | RedirectedResponse>} A promise that resolves to the WebSocket connection details.
 */
export async function getWebSocketConnectionNoToken(
    resource: string,
    pid: string,
    hash: string
): Promise<WebSocketConnectionDetails | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/websocket/${resource}/connectnotoken`, pid, hash, {});

        if (response && response.redirected) {
            return { redirected: true };
        }

        if (!response.websocketUrl) {
            throw new Error('Invalid WebSocket connection response');
        }

        return {
            websocketUrl: response.websocketUrl,
            token: response.token || null
        };
    } catch (error: any) {
        // Log the error for debugging but don't re-throw with additional context
        console.log(`[API] getWebSocketConnectionNoToken failed for ${resource}:`, error.message);

        // Re-throw the original error to preserve the exact error message from the backend
        throw error;
    }
}

/**
 * @async
 * @function sendWorkOrderMessage
 * @description Send a work order message to an SQS queue.
 * @param {string} workOrderId - The ID of the work order.
 * @param {string} stepName - The name of the step.
 * @param {'start' | 'stop'} action - The action to perform.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<{ success: boolean; messageId?: string } | RedirectedResponse>} A promise that resolves to an object indicating success and the message ID.
 */
export async function sendWorkOrderMessage(
    workOrderId: string,
    stepName: string,
    action: 'start' | 'stop',
    pid: string,
    hash: string
): Promise<{ success: boolean; messageId?: string } | RedirectedResponse> {
    return sendSQSMessage({ workOrderId, stepName, action }, pid, hash);
}

/**
 * @async
 * @function putTableItem
 * @description Insert or update an item by id in a table.
 * @param {string} resource - The resource to put the item in.
 * @param {string} id - The ID of the item to put.
 * @param {any} item - The item to put.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<any>} A promise that resolves to the response.
 */
export async function putTableItem(
    resource: string,
    id: string,
    item: any,
    pid: string,
    hash: string
): Promise<any> {
    try {
        const response = await api.put(`${API_BASE_URL}/table/${resource}/${id}`, pid, hash, item);
        if (response && response.redirected) {
            return { redirected: true };
        }
        return response;
    } catch (error: any) {
        console.error(`[API] putTableItem failed for ${resource}/${id}:`, error);
        throw new Error(error.message || 'Failed to put table item');
    }
}

/**
 * @async
 * @function deleteTableItem
 * @description Delete an item by id from a table.
 * @param {string} resource - The resource to delete the item from.
 * @param {string} id - The ID of the item to delete.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<any>} A promise that resolves to the response.
 */
export async function deleteTableItem(
    resource: string,
    id: string,
    pid: string,
    hash: string
): Promise<any> {
    try {
        const response = await api.del(`${API_BASE_URL}/table/${resource}/${id}`, pid, hash);
        if (response && response.redirected) {
            return { redirected: true };
        }
        return response;
    } catch (error: any) {
        console.error(`[API] deleteTableItem failed for ${resource}/${id}:`, error);
        throw new Error(error.message || 'Failed to delete table item');
    }
}

/**
 * @async
 * @function deleteTableItemWithSortKey
 * @description Delete a single item by partition key and sort key (for tables with composite keys).
 * @param {string} resource - The resource (e.g. 'prompts').
 * @param {string} pkName - Partition key attribute name (e.g. 'prompt').
 * @param {string} pkValue - Partition key value.
 * @param {string} skName - Sort key attribute name (e.g. 'language').
 * @param {string} skValue - Sort key value.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<any>}
 */
export async function deleteTableItemWithSortKey(
    resource: string,
    pkName: string,
    pkValue: string,
    skName: string,
    skValue: string,
    pid: string,
    hash: string
): Promise<any> {
    try {
        const response = await api.post(`${API_BASE_URL}/table/${resource}/delete-one`, pid, hash, {
            [pkName]: pkValue,
            [skName]: skValue,
        });
        if (response && response.redirected) {
            return { redirected: true };
        }
        return response;
    } catch (error: any) {
        console.error(`[API] deleteTableItemWithSortKey failed for ${resource}:`, error);
        throw new Error(error.message || 'Failed to delete table item');
    }
}

/**
 * @async
 * @function updateTableItem
 * @description Update an item by id in a table.
 * @param {string} resource - The resource to update the item in.
 * @param {string} id - The ID of the item to update.
 * @param {string} fieldName - The name of the field to update.
 * @param {any} fieldValue - The new value of the field.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<any>} A promise that resolves to the response.
 */
export async function updateTableItem(
    resource: string,
    id: string,
    fieldName: string,
    fieldValue: any,
    pid: string,
    hash: string
): Promise<any> {
    try {
        const response = await api.post(`${API_BASE_URL}/table/${resource}/${id}/update`, pid, hash, {
            fieldName,
            fieldValue
        });
        if (response && response.redirected) {
            return { redirected: true };
        }
        return response;
    } catch (error: any) {
        console.error(`[API] updateTableItem failed for ${resource}/${id}:`, error);
        throw new Error(error.message || 'Failed to update table item');
    }
}

/**
 * @async
 * @function getAllTableItemsFiltered
 * @description Retrieve all items from a table that match a filter.
 * @param {string} resource - The resource to retrieve the items from.
 * @param {string} filterFieldName - The name of the field to filter on.
 * @param {string | boolean} filterFieldValue - The value of the field to filter on.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @param {ProgressCallback} onProgress - A callback function to report progress.
 * @returns {Promise<any[] | RedirectedResponse>} A promise that resolves to an array of items.
 */
export async function getAllTableItemsFiltered(
    resource: string,
    filterFieldName: string,
    filterFieldValue: string | boolean,
    pid: string,
    hash: string,
    onProgress?: ProgressCallback
): Promise<any[] | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/table/${resource}/filtered`, pid, hash, {
            filterFieldName,
            filterFieldValue
        });

        if (response && response.redirected) {
            return { redirected: true };
        }

        return response.items || [];
    } catch (error: any) {
        console.error(`[API] getAllTableItemsFiltered failed for ${resource}:`, error);
        throw new Error(error.message || 'Failed to get filtered table items');
    }
}

/**
 * @async
 * @function queryGetTableItems
 * @description Retrieve items from a table using a query.
 * @param {string} resource - The resource to retrieve the items from.
 * @param {string} primaryKeyValue - The value of the primary key.
 * @param {string} sortKeyValue - The value of the sort key.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @param {ProgressCallback} onProgress - A callback function to report progress.
 * @returns {Promise<any[] | Record<string, any[]> | RedirectedResponse>} A promise that resolves to an array of items or a record of items.
 */
export async function queryGetTableItems(
    resource: string,
    primaryKeyValue: string,
    sortKeyValue: string,
    pid: string,
    hash: string,
    onProgress?: ProgressCallback
): Promise<any[] | Record<string, any[]> | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/table/${resource}/query`, pid, hash, {
            primaryKeyValue,
            sortKeyValue
        });

        if (response && response.redirected) {
            return { redirected: true };
        }

        // Check if we have results (multiple keys) or items (single key)
        if (response.results) {
            return response.results;
        } else {
            return response.items || [];
        }
    } catch (error: any) {
        console.error(`[API] queryGetTableItems failed for ${resource}:`, error);
        throw new Error(error.message || 'Failed to query table items');
    }
}

/**
 * @async
 * @function queryGetTableIndexItems
 * @description Retrieve items from a table using a GSI.
 * @param {string} resource - The resource to retrieve the items from.
 * @param {string} indexName - The name of the index to query.
 * @param {string} pkName - The name of the partition key for the index.
 * @param {string} pkValue - The value of the partition key.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<any[] | RedirectedResponse>} A promise that resolves to an array of items.
 */
export async function queryGetTableIndexItems(
    resource: string,
    indexName: string,
    pkName: string,
    pkValue: string,
    pid: string,
    hash: string
): Promise<any[] | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/table/${resource}/query-index`, pid, hash, {
            indexName,
            pkName,
            pkValue
        });

        if (response && response.redirected) {
            return { redirected: true };
        }

        return response.items || [];
    } catch (error: any) {
        console.error(`[API] queryGetTableIndexItems failed for ${resource}:`, error);
        throw new Error(error.message || 'Failed to query table index items');
    }
}

export interface TablePageQuery {
    /** Partition key value (of the table, or of `index` when given). */
    pk: string;
    /** GSI name, as configured for the resource in the API's tableConfig. */
    index?: string;
    /** Only return items whose sort key is greater than this. */
    after?: string;
    limit?: number;
    /** Sort key order; defaults to newest/greatest first. */
    order?: 'asc' | 'desc';
    /** `nextStart` from the previous page. */
    start?: string;
}

export interface TablePage<T = any> {
    items: T[];
    /** Pass as `start` to fetch the next page; null when the partition is exhausted. */
    nextStart: string | null;
}

/**
 * @async
 * @function queryTablePage
 * @description Retrieve one page of a partition from a table that supports the 'query-page' operation.
 * @param {string} resource - The resource to query.
 * @param {TablePageQuery} query - Partition, optional index, sort key bound, and pagination.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<TablePage | RedirectedResponse>} A promise that resolves to one page of items.
 */
export async function queryTablePage<T = any>(
    resource: string,
    query: TablePageQuery,
    pid: string,
    hash: string
): Promise<TablePage<T> | RedirectedResponse> {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
    });
    try {
        const response = await api.get(`${API_BASE_URL}/table/${resource}/query-page?${params.toString()}`, pid, hash);
        if (response && response.redirected) {
            return { redirected: true };
        }
        return { items: response.items || [], nextStart: response.nextStart ?? null };
    } catch (error: any) {
        console.error(`[API] queryTablePage failed for ${resource}:`, error);
        throw new Error(error.message || 'Failed to query table page');
    }
}

export interface UnsubscribeStatus {
    found: boolean;
    first?: string;
    unsubscribed?: boolean;
    unsubscribeTS?: string;
    resubscribeTS?: string;
    /** Set by setUnsubscribe: false when the participant was already in the requested state. */
    changed?: boolean;
}

/**
 * Hash sent by the unsubscribe app, whose links carry only a pid. The API requires a non-empty
 * hash header but does not check it for hosts configured with secret "none".
 */
const NO_HASH = 'none';

/**
 * @async
 * @function getUnsubscribeStatus
 * @description Fetches the participant's first name and email subscription state.
 * @param {string} pid - The participant ID.
 * @returns {Promise<UnsubscribeStatus | RedirectedResponse>}
 */
export async function getUnsubscribeStatus(pid: string): Promise<UnsubscribeStatus | RedirectedResponse> {
    return await api.get(`${API_BASE_URL}/unsubscribe/status`, pid, NO_HASH);
}

/**
 * @async
 * @function getMantraCombinedTotals
 * @description Community mantra totals, combining the current counter with the accumulations still
 * held on the legacy counting site. The de-duplication happens server-side: the join needs a curated
 * map that must not be exposed to a browser, and the legacy records carry names and email addresses.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<MantraCombinedTotals | RedirectedResponse>}
 */
export async function getMantraCombinedTotals(pid: string, hash: string): Promise<any> {
    try {
        return await api.get(`${API_BASE_URL}/mantra/totals`, pid, hash);
    } catch (error: any) {
        console.error('[API] getMantraCombinedTotals failed:', error);
        throw new Error(error.message || 'Failed to get combined mantra totals');
    }
}

/**
 * @async
 * @function getMantraPersonalCounts
 * @description The caller's own mantra counts with any legacy-site accumulations folded in. Acts
 * only on the requesting participant; there is no id to pass.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<{ counts: Record<string, number>; legacyIds: string[] } | RedirectedResponse>}
 */
export async function getMantraPersonalCounts(pid: string, hash: string): Promise<any> {
    try {
        return await api.get(`${API_BASE_URL}/mantra/personal`, pid, hash);
    } catch (error: any) {
        console.error('[API] getMantraPersonalCounts failed:', error);
        throw new Error(error.message || 'Failed to get personal mantra counts');
    }
}

/**
 * @async
 * @function setUnsubscribe
 * @description Unsubscribes the participant from email (true) or re-subscribes them (false).
 * @param {string} pid - The participant ID.
 * @param {boolean} unsubscribe - The requested state.
 * @returns {Promise<UnsubscribeStatus | RedirectedResponse>}
 */
export async function setUnsubscribe(pid: string, unsubscribe: boolean): Promise<UnsubscribeStatus | RedirectedResponse> {
    return await api.post(`${API_BASE_URL}/unsubscribe/set`, pid, NO_HASH, { unsubscribe });
}

/**
 * @async
 * @function recordRegistrationActivity
 * @description Asks the API to log the participant's just-saved registration in the activity log.
 * Best effort: never throws, so it can't affect the registration itself.
 * @param {string} eventCode - The event the participant registered for.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<void>}
 */
export async function recordRegistrationActivity(eventCode: string, pid: string, hash: string): Promise<void> {
    try {
        await api.post(`${API_BASE_URL}/activity/registration`, pid, hash, { eventCode });
    } catch (error: any) {
        console.warn(`[API] recordRegistrationActivity failed for ${eventCode}:`, error?.message || error);
    }
}

/**
 * @async
 * @function getTableCount
 * @description Get the number of items in a table.
 * @param {string} resource - The resource to get the count from.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<{ count: number } | RedirectedResponse>} A promise that resolves to an object containing the count.
 */
export async function getTableCount(
    resource: string,
    pid: string,
    hash: string
): Promise<{ count: number } | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/table/${resource}/count`, pid, hash, {});

        if (response && response.redirected) {
            console.log(`[API] getTableCount redirected for ${resource} - authentication required`);
            return { redirected: true };
        }

        return { count: response?.count || 0 };
    } catch (error: any) {
        console.error(`[API] getTableCount failed for ${resource}:`, error);

        // Check if this is an authentication error and return redirected response
        if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
            console.log(`[API] getTableCount authentication failed for ${resource} - returning redirected response`);
            return { redirected: true };
        }

        throw new Error(error.message || 'Failed to get table count');
    }
}

/**
 * @async
 * @function authGetAuthList
 * @description Get the list of authentications.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<any[] | RedirectedResponse>} A promise that resolves to an array of authentications.
 */
export async function authGetAuthList(
    pid: string,
    hash: string
): Promise<any[] | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/auth/getAuthList`, pid, hash, {});
        if (response && response.redirected) {
            console.log('[API] authGetAuthList redirected - authentication required');
            return { redirected: true };
        }
        return response?.authRecords || [];
    } catch (error: any) {
        console.error('[API] authGetAuthList failed:', error);
        if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
            console.log('[API] authGetAuthList authentication failed - returning redirected response');
            return { redirected: true };
        }
        throw new Error(error.message || 'Failed to get auth list');
    }
}

/**
 * @async
 * @function authGetViewsProfiles
 * @description Get the views profiles.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<string[] | RedirectedResponse>} A promise that resolves to an array of views profiles.
 */
export async function authGetViewsProfiles(
    pid: string,
    hash: string
): Promise<string[] | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/auth/getViewsProfiles`, pid, hash, {});
        if (response && response.redirected) {
            console.log('[API] authGetViewsProfiles redirected - authentication required');
            return { redirected: true };
        }
        return response?.viewsProfileNames || [];
    } catch (error: any) {
        console.error('[API] authGetViewsProfiles failed:', error);
        if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
            console.log('[API] authGetViewsProfiles authentication failed - returning redirected response');
            return { redirected: true };
        }
        throw new Error(error.message || 'Failed to get views profiles');
    }
}

/**
 * @async
 * @function authPutAuthItem
 * @description Put an authentication item.
 * @param {any} authRecord - The authentication record to put.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<any | RedirectedResponse>} A promise that resolves to the response.
 */
export async function authPutAuthItem(
    authRecord: any,
    pid: string,
    hash: string
): Promise<any | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/auth/putAuthItem`, pid, hash, { authRecord });
        if (response && response.redirected) {
            console.log('[API] authPutAuthItem redirected - authentication required');
            return { redirected: true };
        }
        return response;
    } catch (error: any) {
        console.error('[API] authPutAuthItem failed:', error);
        if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
            console.log('[API] authPutAuthItem authentication failed - returning redirected response');
            return { redirected: true };
        }
        throw new Error(error.message || 'Failed to put auth item');
    }
}

/**
 * @async
 * @function authGetConfigValue
 * @description Get a config value for a specific participant and app/host
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @param {string} key - The config key to retrieve.
 * @returns {Promise<any | RedirectedResponse>} A promise that resolves to the config value.
 */
export async function authGetConfigValue(
    pid: string,
    hash: string,
    key: string
): Promise<any | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/auth/getConfigValue`, pid, hash, { key });
        if (response && response.redirected) {
            console.log('[API] authGetConfigValue redirected - authentication required');
            return { redirected: true };
        }
        return response?.value;
    } catch (error: any) {
        console.error('[API] authGetConfigValue failed:', error);
        if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
            console.log('[API] authGetConfigValue authentication failed - returning redirected response');
            return { redirected: true };
        }
        throw new Error(error.message || 'Failed to get config value');
    }
}

/**
 * @async
 * @function authLinkEmailSend
 * @description Send a link email to a student for a specific app.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @param {string} linkHost - The host to send the link for.
 * @param {string} targetUserPid - The participant ID of the user to send the email to.
 * @returns {Promise<boolean | RedirectedResponse>} A promise that resolves to true if the email was sent successfully.
 */
export async function authLinkEmailSend(
    pid: string,
    hash: string,
    linkHost: string,
    targetUserPid: string
): Promise<boolean | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/auth/linkEmailSend`, pid, hash, {
            linkHost,
            targetUserPid
        });
        if (response && response.redirected) {
            console.log('[API] authLinkEmailSend redirected - authentication required');
            return { redirected: true };
        }
        return response?.success || false;
    } catch (error: any) {
        console.error('[API] authLinkEmailSend failed:', error);
        if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
            console.log('[API] authLinkEmailSend authentication failed - returning redirected response');
            return { redirected: true };
        }
        throw new Error(error.message || 'Failed to send link email');
    }
}

/**
 * @async
 * @function authGetRegistrationLink
 * @description Get a registration link for a specific student and event, using the
 *              register.slsupport.link host and server-side hashing.
 * @param {string} pid - The participant ID of the current authenticated user.
 * @param {string} hash - The verification hash for the current user.
 * @param {string} targetUserPid - The participant ID of the student to generate the link for.
 * @param {string} eventCode - The event code (usually the event aid).
 * @returns {Promise<string | RedirectedResponse>} A promise that resolves to the registration link.
 */
export async function authGetRegistrationLink(
    pid: string,
    hash: string,
    targetUserPid: string,
    eventCode: string
): Promise<string | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/auth/getRegistrationLink`, pid, hash, {
            targetUserPid,
            eventCode
        });
        if (response && response.redirected) {
            console.log('[API] authGetRegistrationLink redirected - authentication required');
            return { redirected: true };
        }
        return response?.link || '';
    } catch (error: any) {
        console.error('[API] authGetRegistrationLink failed:', error);
        if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
            console.log('[API] authGetRegistrationLink authentication failed - returning redirected response');
            return { redirected: true };
        }
        throw new Error(error.message || 'Failed to get registration link');
    }
}

/**
 * @async
 * @function authGetStudentDashboardLink
 * @description Get a student dashboard access link for a participant.
 * @param {string} pid - The participant ID (current user).
 * @param {string} hash - The verification hash (current user).
 * @param {string} targetUserPid - The participant ID to generate a link for.
 * @returns {Promise<string | RedirectedResponse>} A promise that resolves to the link.
 */
export async function authGetStudentDashboardLink(
    pid: string,
    hash: string,
    targetUserPid: string
): Promise<string | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/auth/getStudentDashboardLink`, pid, hash, {
            targetUserPid
        });

        if (response && response.redirected) {
            console.log('[API] authGetStudentDashboardLink redirected - authentication required');
            return { redirected: true };
        }

        return response?.link as string;
    } catch (error: any) {
        console.error('[API] authGetStudentDashboardLink failed:', error);

        if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
            console.log('[API] authGetStudentDashboardLink authentication failed - returning redirected response');
            return { redirected: true };
        }

        throw new Error(error.message || 'Failed to get student dashboard link');
    }
}

/**
 * @async
 * @function authGetActionsProfiles
 * @description Get the actions profiles.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<string[] | RedirectedResponse>} A promise that resolves to an array of actions profiles.
 */
export async function authGetActionsProfiles(
    pid: string,
    hash: string
): Promise<string[] | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/auth/getActionsProfiles`, pid, hash, {});
        if (response && response.redirected) {
            console.log('[API] authGetActionsProfiles redirected - authentication required');
            return { redirected: true };
        }
        return response?.profileNames || [];
    } catch (error: any) {
        console.error('[API] authGetActionsProfiles failed:', error);
        if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
            console.log('[API] authGetActionsProfiles authentication failed - returning redirected response');
            return { redirected: true };
        }
        throw new Error(error.message || 'Failed to get actions profiles');
    }
}

/**
 * @async
 * @function authSignInAdminPost
 * @description POSTs one of the admin sign-in actions (passkeys, devices, limits). Errors keep the API's code
 *              (e.g. AUTH_CANT_CHANGE_OWN_LIMITS) in the message.
 */
async function authSignInAdminPost(action: string, body: any, pid: string, hash: string): Promise<any | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/auth/${action}`, pid, hash, body);
        if (response && response.redirected) {
            console.log(`[API] ${action} redirected - authentication required`);
            return { redirected: true };
        }
        return response;
    } catch (error: any) {
        console.error(`[API] ${action} failed:`, error);
        throw new Error(error.message || `${action} failed`);
    }
}

/**
 * @async
 * @function authSignInSummary
 * @description A participant's passkeys, devices, and per-app passkey mode, device limit and email fallback.
 * @param {string} targetUserPid - The participant.
 */
export async function authSignInSummary(targetUserPid: string, pid: string, hash: string): Promise<any | RedirectedResponse> {
    return authSignInAdminPost('signInSummary', { targetUserPid }, pid, hash);
}

/**
 * @async
 * @function authSetSignInLimits
 * @description Sets or clears (null) a participant's maxPasskeys, per-app maxDevices and per-app emailFallback.
 * @param {string} targetUserPid - The participant.
 * @param {object} changes - { maxPasskeys?, maxDevices?: { [host]: number | null }, emailFallback?: { [host]: boolean | null } }
 */
export async function authSetSignInLimits(targetUserPid: string, changes: any, pid: string, hash: string): Promise<any | RedirectedResponse> {
    return authSignInAdminPost('setSignInLimits', { targetUserPid, changes }, pid, hash);
}

/**
 * @async
 * @function authPasskeyInviteSend
 * @description Emails a participant a single-use passkey enrollment invite that opens linkHost.
 */
export async function authPasskeyInviteSend(targetUserPid: string, linkHost: string, pid: string, hash: string): Promise<any | RedirectedResponse> {
    return authSignInAdminPost('passkeyInviteSend', { targetUserPid, linkHost }, pid, hash);
}

/**
 * @async
 * @function authPasskeyRevoke
 * @description Deletes a participant's passkey and signs out the sessions opened with it.
 */
export async function authPasskeyRevoke(targetUserPid: string, credentialId: string, pid: string, hash: string): Promise<any | RedirectedResponse> {
    return authSignInAdminPost('passkeyRevoke', { targetUserPid, credentialId }, pid, hash);
}

/**
 * @async
 * @function authDeviceRemove
 * @description Removes a participant's device from every app and signs it out.
 */
export async function authDeviceRemove(targetUserPid: string, fingerprint: string, pid: string, hash: string): Promise<any | RedirectedResponse> {
    return authSignInAdminPost('deviceRemove', { targetUserPid, fingerprint }, pid, hash);
}

/**
 * @async
 * @function authGetViews
 * @description Get the views for a participant.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<any[] | RedirectedResponse>} A promise that resolves to an array of views.
 */
export async function authGetViews(
    pid: string,
    hash: string
): Promise<any[] | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/auth/getViews/${pid}`, pid, hash, {});

        if (response && response.redirected) {
            console.log('[API] authGetViews redirected - authentication required');
            return { redirected: true };
        }

        return response?.views || [];
    } catch (error: any) {
        console.error('[API] authGetViews failed:', error);

        // Check if this is an authentication error and return redirected response
        if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
            console.log('[API] authGetViews authentication failed - returning redirected response');
            return { redirected: true };
        }

        throw new Error(error.message || 'Failed to get views');
    }
}

/**
 * @async
 * @function getVimeoShowcaseVideos
 * @description Extract video IDs from a Vimeo showcase.
 * @param {string} showcaseId - The Vimeo showcase ID.
 * @param {boolean} perLanguage - If true, treats showcase as per-language (one showcase per language).
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<Record<string, string> | Array<{index: number, language: string, videoId: string}> | RedirectedResponse>} 
 *   For per-language: array of videos with indices. For multi-language: object mapping language to video ID.
 */
export async function getVimeoShowcaseVideos(
    showcaseId: string,
    perLanguage: boolean,
    pid: string,
    hash: string
): Promise<Record<string, string> | Array<{ index: number, language: string, videoId: string }> | RedirectedResponse> {
    try {
        const response = await api.get(`${API_BASE_URL}/vimeo/videoids?showcaseId=${encodeURIComponent(showcaseId)}&perLanguage=${perLanguage}`, pid, hash);

        if (response && response.redirected) {
            return { redirected: true };
        }

        return response;
    } catch (error: any) {
        console.error(`[API] getVimeoShowcaseVideos failed for showcase ${showcaseId}:`, error);
        throw new Error(error.message || 'Failed to extract showcase videos');
    }
}

/**
 * @async
 * @function translatePromptText
 * @description Translate English prompt text to Czech, French, German, Italian, Portuguese, and Spanish via AWS Translate.
 * @param {string} englishText - The English text to translate.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<Record<string, string> | RedirectedResponse>} A promise that resolves to a map of language name -> text (including English).
 */
export async function translatePromptText(
  englishText: string,
  pid: string,
  hash: string
): Promise<Record<string, string> | RedirectedResponse> {
  try {
    const response = await api.post(`${API_BASE_URL}/translate/prompt`, pid, hash, {
      text: englishText,
    });

    if (response && response.redirected) {
      return { redirected: true };
    }

    return response?.translations ?? {};
  } catch (error: any) {
    console.error('[API] translatePromptText failed:', error);
    if (error.message && (error.message.includes('unauthorized') || error.message.includes('authentication'))) {
      return { redirected: true };
    }
    throw new Error(error.message || 'Failed to translate prompt text');
  }
}

/**
 * @async
 * @function enableVimeoVideoPlayback
 * @description Enable a Vimeo video for playback on the allowed domain.
 * @param {string} videoId - The Vimeo video ID.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<{ success: boolean } | RedirectedResponse>} A promise that resolves to success status.
 */
export async function enableVimeoVideoPlayback(
    videoId: string,
    pid: string,
    hash: string
): Promise<{ success: boolean } | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/vimeo/enable`, pid, hash, { videoId });

        if (response && response.redirected) {
            return { redirected: true };
        }

        return response;
    } catch (error: any) {
        console.error(`[API] enableVimeoVideoPlayback failed for video ${videoId}:`, error);
        throw new Error(error.message || 'Failed to enable video playback');
    }
}

/**
 * GET /api/stripe/config - returns { publishableKey } for Stripe Elements (no key in front-end env).
 */
export async function getStripeConfig(pid: string, hash: string): Promise<{ publishableKey: string } | RedirectedResponse> {
    const response = await api.get(`${API_BASE_URL}/stripe/config`, pid, hash);
    if (response && response.redirected) return { redirected: true };
    return response;
}

/**
 * POST /api/stripe/create - create PaymentIntent; optional cart/summaryString/skuSummary for offering-transactions record.
 * Returns { id, clientSecret, publishableKey }.
 */
export async function createStripePaymentIntent(
    pid: string,
    hash: string,
    body: {
        aid: string;
        pid: string;
        amount: number;
        currency: string;
        description: string;
        cart?: any;
        summaryString?: string;
        skuSummary?: any[];
        eventCode?: string;
        eventName?: string;
        payerEmail?: string;
        anonymousHeartGift?: boolean;
        subEvent?: string;
    }
): Promise<{ id: string; clientSecret: string; publishableKey?: string } | RedirectedResponse> {
    const response = await api.post(`${API_BASE_URL}/stripe/create`, pid, hash, body);
    if (response && response.redirected) return { redirected: true };
    return response;
}

/**
 * POST /api/offering/mock-create - create a mock offering-transaction record for register test mode.
 * Returns { id }.
 */
export async function createMockOfferingTransaction(
    pid: string,
    hash: string,
    body: {
        pid: string;
        amount: number;
        currency: string;
        description: string;
        cart: any;
        summaryString?: string;
        skuSummary?: any[];
        eventCode: string;
        eventName?: string;
        payerEmail?: string;
    }
): Promise<{ id: string } | RedirectedResponse> {
    const response = await api.post(`${API_BASE_URL}/offering/mock-create`, pid, hash, body);
    if (response && response.redirected) return { redirected: true };
    return response;
}

/**
 * POST /api/stripe/update - update PaymentIntent amount.
 */
export async function updateStripePaymentIntent(
    pid: string,
    hash: string,
    body: { paymentIntentId: string; amount: number }
): Promise<unknown | RedirectedResponse> {
    const response = await api.post(`${API_BASE_URL}/stripe/update`, pid, hash, body);
    if (response && response.redirected) return { redirected: true };
    return response;
}

/**
 * POST /api/offering/complete - after Stripe payment succeeded; writes offeringHistory and updates transaction record.
 */
export async function completeOffering(
    pid: string,
    hash: string,
    body: {
        paymentIntentId: string;
        pid: string;
        eventCode: string;
        cart: Array<{ id: string; name: string; currentOfferings?: Record<string, any>; offeringHistory?: Record<string, any> }>;
        subEventNames: string[];
        mockPayment?: boolean;
        skipStudentHistory?: boolean;
    }
): Promise<{ success: boolean } | RedirectedResponse> {
    const response = await api.post(`${API_BASE_URL}/offering/complete`, pid, hash, body);
    if (response && response.redirected) return { redirected: true };
    return response;
} 
/**
 * @interface AudioPlayback
 * @description A minted, time-limited playback URL for one teaching audio track.
 */
export interface AudioPlayback {
    /** CloudFront signed URL. Valid only for this exact track and only until expiresAt. */
    url: string;
    /** Epoch milliseconds at which the signature stops being accepted. */
    expiresAt: number;
    durationSec: number;
    bytes: number;
    language: string;
}

/**
 * @async
 * @function getAudioPlaybackUrl
 * @description Request a playback URL for one event/sub-event/index/language.
 *
 * The server re-checks eligibility for this exact track, so a denial here is authoritative
 * and is deliberately indistinguishable from "no such track".
 * @param {string} aid - The event aid, e.g. 'vy2026'.
 * @param {string} subEvent - The sub-event name, e.g. 'weekend1'.
 * @param {number} index - Session index within the sub-event.
 * @param {string} language - English language name, e.g. 'English'.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<AudioPlayback | RedirectedResponse>} The playback URL, or a redirect marker.
 * @throws {Error} 'AUDIO_NOT_ENTITLED' when the student may not stream this track.
 */
export async function getAudioPlaybackUrl(
    aid: string,
    subEvent: string,
    index: number,
    language: string,
    pid: string,
    hash: string
): Promise<AudioPlayback | RedirectedResponse> {
    try {
        const response = await api.post(`${API_BASE_URL}/audio/playback-url`, pid, hash, {
            aid,
            subEvent,
            index,
            language,
        });

        if (response && response.redirected) {
            return { redirected: true };
        }

        return response as AudioPlayback;
    } catch (error: any) {
        console.error(`[API] getAudioPlaybackUrl failed for ${aid}/${subEvent}[${index}]/${language}:`, error);
        throw new Error(error.message || 'Failed to get audio playback URL');
    }
}

/** A pull request, as recovered from the commit that landed it. */
export interface DeployPullRequest {
    number: number;
    title: string;
    url: string;
}

/** One release-* tag, with its notes. */
export interface DeployRelease {
    tag: string;
    sha: string;
    shortSha: string;
    /** ISO 8601; empty if unknown. */
    date: string;
    promotedBy: string;
    reason: string;
    previousTag: string | null;
    compareUrl: string | null;
    pullRequests: DeployPullRequest[];
}

/** A pull request merged on the tracked branch. */
export interface DeployChange extends DeployPullRequest {
    /** The merge or squash commit on the branch. */
    sha: string;
    shortSha: string;
    /** ISO 8601; empty if unknown. */
    date: string;
}

/** What GET /deploy/version returns for one build. */
export interface DeployVersionInfo {
    sha: string;
    shortSha: string;
    /** Release tag, else the short commit (prefixed "dev · " on dev). */
    label: string;
    releaseTag: string | null;
    environment: string;
    branch: string;
    commit: { subject: string; date: string; url: string } | null;
    /** Newest first; empty when the repository has no release tags. */
    releases: DeployRelease[];
    /** Pull requests recently merged on the branch, newest first; filled only when there are no releases. */
    changes: DeployChange[];
    /** Why something above is missing. Empty when everything resolved. */
    reason: string;
}

/**
 * @async
 * @function getDeploymentVersion
 * @description The version badge's label and history for one build, read from git by the API.
 * @param {string} sha - The build's full 40-character commit SHA.
 * @param {string} pid - The participant ID.
 * @param {string} hash - The verification hash.
 * @returns {Promise<DeployVersionInfo | RedirectedResponse>} The version info, or a redirect marker.
 */
export async function getDeploymentVersion(
    sha: string,
    pid: string,
    hash: string
): Promise<DeployVersionInfo | RedirectedResponse> {
    try {
        const response = await api.get(`${API_BASE_URL}/deploy/version?sha=${encodeURIComponent(sha)}`, pid, hash);

        if (response && response.redirected) {
            return { redirected: true };
        }

        return response as DeployVersionInfo;
    } catch (error: any) {
        console.error(`[API] getDeploymentVersion failed for ${sha.substring(0, 7)}:`, error);
        throw new Error(error.message || 'Failed to get version info');
    }
}
