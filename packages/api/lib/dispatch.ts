/**
 * @file packages/api/lib/dispatch.ts
 * @copyright Robert E. Taylor, Extropic Systems, 2025
 * @license MIT
 * @description Dispatches API requests to the appropriate handlers.
 */

import { NextApiRequest, NextApiResponse } from 'next';
import { tables, TableConfig, tableGetConfig } from './tableConfig';
import { websockets, WebSocketConfig, websocketGetConfig } from './websocketConfig';
import { listAll, listAllChunked, getOne, deleteOne, deleteOneWithSort, updateItem, updateItemWithCondition, listAllFiltered, putOne, countAll, batchGetItems, listAllQueryBeginsWithSortKeyMultiple, queryIndex, queryPage } from './dynamoClient';
import { verificationEmailSend, verificationEmailCallback, verificationCheck, createToken, getActionsProfiles, getAuthList, getViews, getViewsProfiles, putAuthItem, linkEmailSend, getConfigValue, authGetRegisterLink, authGetLink } from './authUtils';
import { serialize } from 'cookie';
import { v4 as uuidv4 } from 'uuid';
import { sendWorkOrderMessage } from './sqsClient';
import { extractShowcaseToVideoList, enableVideoPlayback, ShowcaseLanguageError } from './vimeoClient';
import { stripeCreatePaymentIntent, stripeUpdatePaymentIntent } from './stripe';
import { putOfferingTransaction, completeOffering, updateOfferingTransactionRefund } from './offering';
import { translatePromptFromEnglish } from './translate';
import { resolveAudioEntitlement, signAudioUrl } from './audio';
import { recordRegistration } from './activity';
import { deviceList, deviceRemove } from './devices';
import { signInSummary, setSignInLimits } from './signInSettings';
import { passkeyInviteSend, passkeyRegisterOptions, passkeyRegisterVerify, passkeyAuthOptions, passkeyAuthVerify, passkeyList, passkeyRevoke } from './passkeys';
import { getUnsubscribeStatus, setUnsubscribe } from './unsubscribe';
import { dispatchDeploy } from './versionInfo';
import { getCombinedTotals, personalMergedCounts } from './mantra';

/**
 * @async
 * @function dispatchTable
 * @description Dispatches table-related API requests.
 * @param {string} resource - The resource to dispatch the request to.
 * @param {string | undefined} id - The ID of the resource.
 * @param {NextApiRequest} req - The Next.js API request object.
 * @param {NextApiResponse} res - The Next.js API response object.
 * @returns {Promise<void>}
 */
function normalizeHostHeader(rawHost: string | string[] | undefined): string | undefined {
  if (!rawHost) return undefined;
  const first = Array.isArray(rawHost) ? rawHost[0] : rawHost;
  if (!first) return undefined;
  // Strip protocol if present, then take just hostname (no port, no path)
  const withoutProtocol = first.replace(/^https?:\/\//i, '').trim();
  const hostOnly = withoutProtocol.split('/')[0]; // drop any path/query
  return hostOnly.split(':')[0].trim(); // drop port
}

async function dispatchTable(
  resource: string,
  id: string | undefined,
  req: NextApiRequest,
  res: NextApiResponse
) {
  try {
    const cfg = tables.find((t: TableConfig) => t.resource === resource);
    if (!cfg) {
      return res.status(404).json({ error: `Unknown resource: ${resource}` });
    }

    const tableName = process.env[cfg.envVar]!;
    if (!tableName) throw new Error(`Missing env var: ${cfg.envVar}`);

    let oidcToken = req.headers['x-vercel-oidc-token'] as string;
    if (!oidcToken && process.env.NODE_ENV === 'development') {
      oidcToken = process.env.VERCEL_OIDC_TOKEN!;
    }

    const appRole = (req as any).userRole || process.env.DEFAULT_GUEST_ROLE_ARN!;


    // LIST
    if (req.method === 'GET' && !id && cfg.ops.includes('list')) {
      const items = await listAll(tableName, appRole, oidcToken);
      return res.status(200).json(items);
    }

    // LIST CHUNKED (POST method for chunked scanning)
    if (req.method === 'POST' && !id && req.body && req.body.limit) {
      const { limit, lastEvaluatedKey, scanParams = {}, projectionExpression, expressionAttributeNames } = req.body;
      const result = await listAllChunked(tableName, scanParams, lastEvaluatedKey, limit, appRole, projectionExpression, expressionAttributeNames, oidcToken);
      return res.status(200).json(result);
    }

    // LIST CHUNKED (special case when id is "chunked")
    if (req.method === 'POST' && id === 'chunked' && req.body && req.body.limit) {
      const { limit, lastEvaluatedKey, scanParams = {}, projectionExpression, expressionAttributeNames } = req.body;
      const result = await listAllChunked(tableName, scanParams, lastEvaluatedKey, limit, appRole, projectionExpression, expressionAttributeNames, oidcToken);
      return res.status(200).json(result);
    }

    // LIST FILTERED (POST method for filtered scanning)
    if (req.method === 'POST' && id === 'filtered' && req.body && req.body.filterFieldName && req.body.filterFieldValue) {
      const { filterFieldName, filterFieldValue } = req.body;
      const items = await listAllFiltered(tableName, filterFieldName, filterFieldValue, appRole, oidcToken);
      return res.status(200).json({ items });
    }

    // QUERY (POST method for querying with begins_with on sort key)
    if (req.method === 'POST' && id === 'query' && req.body && req.body.primaryKeyValue && req.body.sortKeyValue && cfg.ops.includes('query')) {
      const { primaryKeyValue, sortKeyValue } = req.body;
      const results = await listAllQueryBeginsWithSortKeyMultiple(tableName, cfg.pk, primaryKeyValue, cfg.sk, sortKeyValue, appRole, oidcToken);
      return res.status(200).json({ results });
    }

    // QUERY INDEX (POST method for querying a GSI)
    if (req.method === 'POST' && id === 'query-index' && req.body && req.body.indexName && req.body.pkName && req.body.pkValue && cfg.ops.includes('query-index')) {
      const { indexName, pkName, pkValue } = req.body;
      const items = await queryIndex(tableName, indexName, pkName, pkValue, appRole, oidcToken);
      return res.status(200).json({ items });
    }

    // BATCH GET (POST method for batch retrieval by IDs)
    if (req.method === 'POST' && id === 'batch' && req.body && req.body.ids && Array.isArray(req.body.ids)) {
      const { ids } = req.body;
      const items = await batchGetItems(tableName, cfg.pk, ids, appRole, oidcToken);
      return res.status(200).json(items);
    }

    // COUNT (POST method for counting items)
    if (req.method === 'POST' && id === 'count' && cfg.ops.includes('count')) {
      const count = await countAll(tableName, appRole, oidcToken);
      return res.status(200).json({ count });
    }

    // DELETE ONE BY COMPOSITE KEY (POST method for tables with sort key)
    if (req.method === 'POST' && id === 'delete-one' && cfg.sk && cfg.ops.includes('delete') && req.body && typeof req.body === 'object') {
      const pkVal = req.body[cfg.pk];
      const skVal = req.body[cfg.sk];
      if (pkVal == null || skVal == null) {
        return res.status(400).json({ error: `Missing body: ${cfg.pk} and ${cfg.sk} required` });
      }
      await deleteOneWithSort(tableName, cfg.pk, pkVal, cfg.sk, skVal, appRole, oidcToken);
      return res.status(204).end();
    }

    // QUERY PAGE (GET: one page of a partition, newest first by default)
    // ?pk=<value>[&index=<name>][&after=<sort key>][&limit=<n>][&order=asc][&start=<base64url JSON key>]
    if (req.method === 'GET' && id === 'query-page' && cfg.ops.includes('query-page')) {
      const param = (name: string) => {
        const value = req.query[name];
        return typeof value === 'string' && value !== '' ? value : undefined;
      };
      const pkValue = param('pk');
      if (!pkValue) {
        return res.status(400).json({ error: 'Missing query parameter: pk' });
      }
      const indexName = param('index');
      const keys = indexName ? cfg.indexes?.[indexName] : { pk: cfg.pk, sk: cfg.sk };
      if (!keys) {
        return res.status(400).json({ error: `Unknown index for ${resource}: ${indexName}` });
      }
      const limit = Math.min(Math.max(parseInt(param('limit') ?? '100', 10) || 100, 1), 500);
      let exclusiveStartKey: Record<string, any> | undefined;
      const start = param('start');
      if (start) {
        try {
          exclusiveStartKey = JSON.parse(Buffer.from(start, 'base64url').toString('utf8'));
        } catch {
          return res.status(400).json({ error: 'Invalid start key' });
        }
        // Only key attributes, as strings, may be passed back in.
        const allowed = new Set([cfg.pk, cfg.sk, keys.pk, keys.sk].filter(Boolean));
        const valid = exclusiveStartKey && typeof exclusiveStartKey === 'object' && !Array.isArray(exclusiveStartKey) &&
          Object.entries(exclusiveStartKey).every(([k, v]) => allowed.has(k) && typeof v === 'string');
        if (!valid) {
          return res.status(400).json({ error: 'Invalid start key' });
        }
      }
      const result = await queryPage(tableName, {
        pkName: keys.pk,
        pkValue,
        indexName,
        skName: keys.sk || undefined,
        skAfter: param('after'),
        limit,
        ascending: param('order') === 'asc',
        exclusiveStartKey,
      }, appRole, oidcToken);
      return res.status(200).json({
        items: result.items,
        nextStart: result.lastEvaluatedKey
          ? Buffer.from(JSON.stringify(result.lastEvaluatedKey), 'utf8').toString('base64url')
          : null,
      });
    }

    // GET ONE
    if (req.method === 'GET' && id && cfg.ops.includes('get')) {
      const item = await getOne(tableName, cfg.pk, id, appRole, oidcToken);
      return item ? res.status(200).json(item) : res.status(404).json({ error: `${resource} ${id} not found` });
    }

    // PUT ONE (upsert)
    if (req.method === 'PUT' && id && cfg.ops.includes('put')) {
      if (!req.body || typeof req.body !== 'object') {
        return res.status(400).json({ error: 'Missing or invalid request body for PUT' });
      }
      // Upsert the item using the provided body
      await putOne(tableName, req.body, appRole, oidcToken);
      return res.status(200).json({ success: true });
    }

    // UPDATE ITEM (POST method for updating specific fields)
    if (req.method === 'POST' && id && req.body && req.body.fieldName && req.body.fieldValue !== undefined) {
      const { fieldName, fieldValue } = req.body;

      // Handle field deletion when fieldValue is null
      if (fieldValue === null) {
        let expressionAttributeNames: Record<string, string>;
        let updateExpression: string;

        if (fieldName.includes('.')) {
          const pathParts = fieldName.split('.');
          expressionAttributeNames = {};

          // Create expression attribute names for each path part
          pathParts.forEach((part, index) => {
            expressionAttributeNames[`#part${index}`] = part;
          });

          // Build the REMOVE expression for nested path
          updateExpression = 'REMOVE ';
          for (let i = 0; i < pathParts.length; i++) {
            if (i === 0) {
              updateExpression += `#part${i}`;
            } else {
              updateExpression += `.#part${i}`;
            }
          }
        } else {
          // Handle simple field removal
          expressionAttributeNames = { '#fieldName': fieldName };
          updateExpression = `REMOVE #fieldName`;
        }

        // Use conditional update for work-orders to prevent recreating deleted items
        if (resource === 'work-orders') {
          try {
            await updateItemWithCondition(tableName, { [cfg.pk]: id }, updateExpression, {}, expressionAttributeNames, appRole, oidcToken);
            return res.status(200).json({ success: true });
          } catch (error: any) {
            // If the item doesn't exist, return success since the goal (unlocked state) is achieved
            if (error.name === 'ConditionalCheckFailedException') {
              console.log(`[API] Work order ${id} does not exist, skipping update`);
              return res.status(200).json({ success: true });
            }
            throw error;
          }
        } else {
          await updateItem(tableName, { [cfg.pk]: id }, updateExpression, {}, expressionAttributeNames, appRole, oidcToken);
          return res.status(200).json({ success: true });
        }
      } else {
        // Handle nested field updates (e.g., "programs.sw2025.accepted")
        let expressionAttributeNames: Record<string, string>;
        let updateExpression: string;
        const expressionAttributeValues = { ':fieldValue': fieldValue };

        if (fieldName.includes('.')) {
          const pathParts = fieldName.split('.');
          expressionAttributeNames = {};

          // Create expression attribute names for each path part
          pathParts.forEach((part, index) => {
            expressionAttributeNames[`#part${index}`] = part;
          });

          // Build the update expression for nested path
          updateExpression = 'SET ';
          for (let i = 0; i < pathParts.length; i++) {
            if (i === 0) {
              updateExpression += `#part${i}`;
            } else {
              updateExpression += `.#part${i}`;
            }
          }
          updateExpression += ' = :fieldValue';
        } else {
          // Handle simple field updates
          expressionAttributeNames = { '#fieldName': fieldName };
          updateExpression = `SET #fieldName = :fieldValue`;
        }

        // Use conditional update for work-orders to prevent recreating deleted items
        if (resource === 'work-orders') {
          try {
            await updateItemWithCondition(tableName, { [cfg.pk]: id }, updateExpression, expressionAttributeValues, expressionAttributeNames, appRole, oidcToken);
            return res.status(200).json({ success: true });
          } catch (error: any) {
            // If the item doesn't exist, return success since the goal (unlocked state) is achieved
            if (error.name === 'ConditionalCheckFailedException') {
              console.log(`[API] Work order ${id} does not exist, skipping update`);
              return res.status(200).json({ success: true });
            }
            throw error;
          }
        } else {
          await updateItem(tableName, { [cfg.pk]: id }, updateExpression, expressionAttributeValues, expressionAttributeNames, appRole, oidcToken);
          return res.status(200).json({ success: true });
        }
      }
    }

    // DELETE
    if (req.method === 'DELETE' && id && cfg.ops.includes('delete')) {
      await deleteOne(tableName, cfg.pk, id, appRole, oidcToken);
      return res.status(204).end();
    }

    // Method Not Allowed
    const allowed: string[] = [];
    if (cfg.ops.includes('list')) allowed.push('GET');
    if (cfg.ops.includes('get')) allowed.push('GET');
    if (cfg.ops.includes('delete')) allowed.push('DELETE');
    if (cfg.ops.includes('put')) allowed.push('PUT');
    if (cfg.ops.includes('count')) allowed.push('POST'); // Allow POST for count operations
    allowed.push('POST'); // Allow POST for updates and filtered queries
    res.setHeader('Allow', allowed);
    return res.status(405).end(`Method ${req.method} Not Allowed`);
  } catch (error: any) {
    console.error(`Table operation failed for resource ${resource}:`, error);

    // Handle specific AWS error types
    if (error.name === 'ConditionalCheckFailedException') {
      return res.status(400).json({ error: 'Condition check failed: Item does not exist or condition not met' });
    }
    if (error.name === 'ResourceNotFoundException') {
      return res.status(404).json({ error: 'Table not found' });
    }
    if (error.name === 'ProvisionedThroughputExceededException') {
      return res.status(429).json({ error: 'Request rate exceeded. Please try again later.' });
    }
    if (error.name === 'ThrottlingException') {
      return res.status(429).json({ error: 'Request throttled. Please try again later.' });
    }
    if (error.name === 'ValidationException') {
      return res.status(400).json({ error: `Validation error: ${error.message}` });
    }

    // Generic error handling
    const errorMessage = error.message || 'An unexpected error occurred';
    return res.status(500).json({ error: errorMessage });
  }
}

/**
 * @async
 * @function dispatchAuth
 * @description Dispatches authentication-related API requests.
 * @param {string} action - The action to dispatch the request to.
 * @param {string | undefined} id - The ID of the resource.
 * @param {NextApiRequest} req - The Next.js API request object.
 * @param {NextApiResponse} res - The Next.js API response object.
 * @returns {Promise<void>}
 */
async function dispatchAuth(
  action: string,
  id: string | undefined,
  req: NextApiRequest,
  res: NextApiResponse
) {
  // Extract parameters from request headers and body
  const pid = req.headers['x-user-id'] as string;
  const hash = req.headers['x-verification-hash'] as string;
  const host = req.headers['x-host'] as string;
  const deviceFingerprint = req.headers['x-device-fingerprint'] as string;
  const clientIp = req.headers['x-forwarded-for'] as string || req.socket.remoteAddress || null;
  const userAgent = req.headers['user-agent'];
  let oidcToken = req.headers['x-vercel-oidc-token'] as string;
  if (!oidcToken && process.env.NODE_ENV === 'development') {
    oidcToken = process.env.VERCEL_OIDC_TOKEN!;
  }


  // Validate required parameters
  if (!pid || !hash || !host || !deviceFingerprint) {
    return res.status(400).json({ error: 'Missing required authentication parameters' });
  }

  try {
    switch (action) {
      case 'verificationEmailSend':
        const sendResult = await verificationEmailSend(pid, hash, host, deviceFingerprint, clientIp, oidcToken);
        return res.status(200).json({ success: sendResult });
      case 'verificationEmailCallback':
        if (!id) {
          return res.status(400).json({ error: 'Verification token ID is required for callback' });
        }
        const callbackResult = await verificationEmailCallback(pid, hash, host, deviceFingerprint, id, oidcToken, userAgent);
        return res.status(200).json(callbackResult);
      case 'verificationCheck':
        const checkResult = await verificationCheck(pid, hash, host, deviceFingerprint, oidcToken, userAgent);
        return res.status(200).json(checkResult);
      case 'getActionsProfiles':
        const profileNames = await getActionsProfiles(oidcToken);
        return res.status(200).json({ profileNames });
      case 'getAuthList':
        const authRecords = await getAuthList(pid, oidcToken);
        return res.status(200).json({ authRecords });
      case 'getViewsProfiles':
        const viewsProfileNames = await getViewsProfiles(oidcToken);
        return res.status(200).json({ viewsProfileNames });
      case 'getViews':
        const viewsListData = await getViews(pid, host, oidcToken);
        console.log('dispatchAuth getViews: returning views data:', { views: viewsListData });
        return res.status(200).json({ views: viewsListData });
      case 'putAuthItem':
        const { authRecord } = req.body;
        if (!authRecord || !authRecord.id) {
          return res.status(400).json({ error: 'Missing required parameters: authRecord with id' });
        }
        await putAuthItem(authRecord.id, authRecord, pid, host, oidcToken);
        return res.status(200).json({ success: true });
      case 'linkEmailSend':
        const { linkHost, targetUserPid } = req.body;
        if (!linkHost) {
          return res.status(400).json({ error: 'Missing required parameter: linkHost' });
        }
        if (!targetUserPid) {
          return res.status(400).json({ error: 'Missing required parameter: targetUserPid' });
        }
        const linkEmailResult = await linkEmailSend(pid, hash, host, linkHost, targetUserPid, oidcToken);
        return res.status(200).json({ success: linkEmailResult });
      case 'getConfigValue':
        const { key } = req.body;
        if (!key) {
          return res.status(400).json({ error: 'Missing required parameter: key' });
        }
        const configValue = await getConfigValue(pid, host, key, oidcToken);
        return res.status(200).json({ value: configValue });
      case 'getRegistrationLink':
        {
          const { targetUserPid, eventCode } = req.body;
          if (!targetUserPid) {
            return res.status(400).json({ error: 'Missing required parameter: targetUserPid' });
          }
          if (!eventCode) {
            return res.status(400).json({ error: 'Missing required parameter: eventCode' });
          }
          const link = await authGetRegisterLink(targetUserPid, eventCode, oidcToken);
          return res.status(200).json({ link });
        }
      case 'getStudentDashboardLink':
        {
          const { targetUserPid } = req.body;
          if (!targetUserPid) {
            return res.status(400).json({ error: 'Missing required parameter: targetUserPid' });
          }

          // Link host comes from config table: key = 'studentDashboardLinkHost'
          const cfg = tableGetConfig('config');
          const configItem = await getOne(cfg.tableName, cfg.pk, 'studentDashboardLinkHost', process.env.AUTH_ROLE_ARN!, oidcToken);
          const linkHost = configItem?.value;
          if (!linkHost || typeof linkHost !== 'string') {
            return res.status(500).json({ error: 'Missing or invalid config: studentDashboardLinkHost' });
          }

          const link = await authGetLink(targetUserPid, linkHost, oidcToken);
          return res.status(200).json({ link });
        }
      case 'passkeyInviteSend':
        {
          const { targetUserPid, linkHost } = req.body;
          if (!targetUserPid || !linkHost) {
            return res.status(400).json({ error: 'Missing required parameters: targetUserPid, linkHost' });
          }
          const result = await passkeyInviteSend(pid, targetUserPid, linkHost, host, oidcToken);
          return res.status(200).json(result);
        }
      case 'passkeyRegisterOptions':
        {
          const { invite } = req.body;
          if (!invite) {
            return res.status(400).json({ error: 'Missing required parameter: invite' });
          }
          const result = await passkeyRegisterOptions(pid, hash, host, deviceFingerprint, invite, oidcToken);
          return res.status(200).json(result);
        }
      case 'passkeyRegisterVerify':
        {
          const { invite, challengeId, response } = req.body;
          if (!invite || !challengeId || !response) {
            return res.status(400).json({ error: 'Missing required parameters: invite, challengeId, response' });
          }
          const result = await passkeyRegisterVerify(pid, hash, host, deviceFingerprint, challengeId, invite, response, clientIp, oidcToken, userAgent);
          return res.status(200).json(result);
        }
      case 'passkeyAuthOptions':
        {
          const result = await passkeyAuthOptions(pid, hash, host, deviceFingerprint, oidcToken);
          return res.status(200).json(result);
        }
      case 'passkeyAuthVerify':
        {
          const { challengeId, response } = req.body;
          if (!challengeId || !response) {
            return res.status(400).json({ error: 'Missing required parameters: challengeId, response' });
          }
          const result = await passkeyAuthVerify(pid, hash, host, deviceFingerprint, challengeId, response, oidcToken, userAgent);
          return res.status(200).json(result);
        }
      case 'passkeyList':
        {
          const { targetUserPid } = req.body;
          if (!targetUserPid) {
            return res.status(400).json({ error: 'Missing required parameter: targetUserPid' });
          }
          const passkeys = await passkeyList(pid, targetUserPid, oidcToken);
          return res.status(200).json({ passkeys });
        }
      case 'passkeyRevoke':
        {
          const { targetUserPid, credentialId } = req.body;
          if (!targetUserPid || !credentialId) {
            return res.status(400).json({ error: 'Missing required parameters: targetUserPid, credentialId' });
          }
          const result = await passkeyRevoke(pid, targetUserPid, credentialId, oidcToken);
          return res.status(200).json(result);
        }
      case 'deviceList':
        {
          const { targetUserPid } = req.body;
          if (!targetUserPid) {
            return res.status(400).json({ error: 'Missing required parameter: targetUserPid' });
          }
          const result = await deviceList(pid, targetUserPid, oidcToken);
          return res.status(200).json(result);
        }
      case 'deviceRemove':
        {
          const { targetUserPid, fingerprint } = req.body;
          if (!targetUserPid || !fingerprint) {
            return res.status(400).json({ error: 'Missing required parameters: targetUserPid, fingerprint' });
          }
          const result = await deviceRemove(pid, targetUserPid, fingerprint, oidcToken);
          return res.status(200).json(result);
        }
      case 'signInSummary':
        {
          const { targetUserPid } = req.body;
          if (!targetUserPid) {
            return res.status(400).json({ error: 'Missing required parameter: targetUserPid' });
          }
          const result = await signInSummary(pid, targetUserPid, oidcToken);
          return res.status(200).json(result);
        }
      case 'setSignInLimits':
        {
          const { targetUserPid, changes } = req.body;
          if (!targetUserPid || !changes) {
            return res.status(400).json({ error: 'Missing required parameters: targetUserPid, changes' });
          }
          const result = await setSignInLimits(pid, targetUserPid, changes, host, oidcToken);
          return res.status(200).json(result);
        }
      default:
        return res.status(404).json({ error: `Unknown auth action: ${action}` });
    }
  } catch (error: any) {
    console.error(`Auth action ${action} failed:`, error);
    return res.status(500).json({ error: error.message || 'Authentication action failed' });
  }
}

/**
 * @async
 * @function dispatchWebSocket
 * @description Dispatches WebSocket-related API requests.
 * @param {string} resource - The resource to dispatch the request to.
 * @param {string} action - The action to dispatch the request to.
 * @param {string | undefined} id - The ID of the resource.
 * @param {NextApiRequest} req - The Next.js API request object.
 * @param {NextApiResponse} res - The Next.js API response object.
 * @returns {Promise<void>}
 */
async function dispatchWebSocket(
  resource: string,
  action: string,
  id: string | undefined,
  req: NextApiRequest,
  res: NextApiResponse
) {
  // Extract parameters from request headers
  const pid = req.headers['x-user-id'] as string;
  const hash = req.headers['x-verification-hash'] as string;
  const host = req.headers['x-host'] as string;
  const deviceFingerprint = req.headers['x-device-fingerprint'] as string;

  // Validate required parameters
  if (!pid || !hash || !host || !deviceFingerprint) {
    return res.status(400).json({ error: 'Missing required authentication parameters' });
  }

  try {
    // Get WebSocket configuration
    const wsConfig = websocketGetConfig(resource);

    switch (action) {
      case 'connect':
        // Create a JWT token for WebSocket authentication using the centralized createToken function
        const websocketActions = ['websocket:connect'];
        const token = createToken(pid, deviceFingerprint, websocketActions, undefined, host);

        let url = `${wsConfig.websocketUrl}?token=${token}`;
        if (resource === 'students') {
          url += '&tableType=students';
        } else if (resource === 'work-orders') {
          url += '&tableType=work-orders';
        }
        // Extract token from request headers for logging/auth context if needed
        let oidcToken = req.headers['x-vercel-oidc-token'] as string;
        if (!oidcToken && process.env.NODE_ENV === 'development') {
          oidcToken = process.env.VERCEL_OIDC_TOKEN!;
        }


        console.log("DISPATCH: websocket url: ", url);
        // Return the WebSocket URL with token and tableType if needed
        return res.status(200).json({
          websocketUrl: url,
          token: token
        });
      case 'connectnotoken':
        // Return the WebSocket URL without token for testing error handling
        console.log("DISPATCH: websocket url (no token): ", wsConfig.websocketUrl);

        // Return the WebSocket URL without token
        return res.status(200).json({
          websocketUrl: wsConfig.websocketUrl,
          token: null
        });
      default:
        return res.status(404).json({ error: `Unknown websocket action: ${action}` });
    }
  } catch (error: any) {
    console.error(`WebSocket action ${action} failed:`, error);
    return res.status(500).json({ error: error.message || 'WebSocket action failed' });
  }
}

/**
 * @async
 * @function dispatchSQS
 * @description Dispatches SQS-related API requests.
 * @param {string} action - The action to dispatch the request to.
 * @param {string | undefined} id - The ID of the resource.
 * @param {NextApiRequest} req - The Next.js API request object.
 * @param {NextApiResponse} res - The Next.js API response object.
 * @returns {Promise<void>}
 */
async function dispatchSQS(
  action: string,
  id: string | undefined,
  req: NextApiRequest,
  res: NextApiResponse
) {
  // Extract parameters from request headers
  const pid = req.headers['x-user-id'] as string;
  const hash = req.headers['x-verification-hash'] as string;
  const host = req.headers['x-host'] as string;
  const deviceFingerprint = req.headers['x-device-fingerprint'] as string;
  let oidcToken = req.headers['x-vercel-oidc-token'] as string;
  if (!oidcToken && process.env.NODE_ENV === 'development') {
    oidcToken = process.env.VERCEL_OIDC_TOKEN!;
  }
  const appRole = (req as any).userRole || process.env.DEFAULT_GUEST_ROLE_ARN!;


  // Validate required parameters
  if (!pid || !hash || !host || !deviceFingerprint) {
    return res.status(400).json({ error: 'Missing required authentication parameters' });
  }

  try {
    switch (action) {
      case 'send':
        const { workOrderId, stepName, action: messageAction } = req.body;

        if (!workOrderId || !stepName || !messageAction) {
          return res.status(400).json({ error: 'Missing required parameters: workOrderId, stepName, action' });
        }

        if (!['start', 'stop'].includes(messageAction)) {
          return res.status(400).json({ error: 'Invalid action. Must be "start" or "stop"' });
        }

        // Use the new SQS client
        console.log(`[SQS-SEND] Sending work order message:`, { workOrderId, stepName, action: messageAction });
        console.log(`[SQS-SEND] Timestamp: ${new Date().toISOString()}`);

        try {
          // Send SQS message to email-agent
          const result = await sendWorkOrderMessage(workOrderId, stepName, messageAction, appRole, oidcToken);
          console.log(`[SQS-SEND] SUCCESS: Sent ${messageAction} message for work order ${workOrderId}, step ${stepName}`);
          return res.status(200).json({ success: true, messageId: result.MessageId });
        } catch (error: any) {
          console.error(`[SQS-SEND] ERROR: Failed to send ${messageAction} message for work order ${workOrderId}, step ${stepName}:`, error);
          return res.status(500).json({ error: error.message || 'Failed to send SQS message' });
        }
      default:
        return res.status(404).json({ error: `Unknown SQS action: ${action}` });
    }
  } catch (error: any) {
    console.error(`SQS action ${action} failed:`, error);
    return res.status(500).json({ error: error.message || 'SQS action failed' });
  }
}

/**
 * @async
 * @function dispatchVimeo
 * @description Dispatches Vimeo-related API requests.
 * @param {string} resource - The resource name ('videoids' for GET, 'enable' for POST).
 * @param {NextApiRequest} req - The Next.js API request object.
 * @param {NextApiResponse} res - The Next.js API response object.
 * @returns {Promise<void>}
 */
async function dispatchVimeo(
  resource: string,
  req: NextApiRequest,
  res: NextApiResponse
) {
  // Extract parameters from request headers
  const pid = req.headers['x-user-id'] as string;
  const hash = req.headers['x-verification-hash'] as string;
  const host = req.headers['x-host'] as string;
  const deviceFingerprint = req.headers['x-device-fingerprint'] as string;

  // Validate required parameters
  if (!pid || !hash || !host || !deviceFingerprint) {
    return res.status(400).json({ error: 'Missing required authentication parameters' });
  }

  try {
    // GET: Extract video IDs from showcase
    if (req.method === 'GET') {
      const showcaseId = req.query.showcaseId as string;
      const perLanguage = req.query.perLanguage === 'true';

      if (!showcaseId) {
        return res.status(400).json({ error: 'Missing required parameter: showcaseId' });
      }

      try {
        const videoList = await extractShowcaseToVideoList(showcaseId, perLanguage);
        return res.status(200).json(videoList);
      } catch (error: any) {
        console.error(`[VIMEO] Error extracting showcase ${showcaseId}:`, error);
        if (error instanceof ShowcaseLanguageError) {
          return res.status(422).json({ error: error.message });
        }
        if (/Vimeo API error: 429/.test(error.message || '')) {
          return res.status(429).json({ error: 'Vimeo is rate limiting requests. Please wait a minute and try again.' });
        }
        if (/Vimeo API error: (403|404)/.test(error.message || '')) {
          return res.status(404).json({ error: `Showcase ${showcaseId} is not accessible to the configured Vimeo account(s)` });
        }
        return res.status(500).json({ error: error.message || 'Failed to extract showcase videos' });
      }
    }

    // POST: Enable video playback
    if (req.method === 'POST') {
      const { videoId } = req.body;

      if (!videoId) {
        return res.status(400).json({ error: 'Missing required parameter: videoId' });
      }

      try {
        await enableVideoPlayback(videoId);
        return res.status(200).json({ success: true });
      } catch (error: any) {
        console.error(`[VIMEO] Error enabling video ${videoId}:`, error);
        if (/Vimeo API error: 429/.test(error.message || '')) {
          return res.status(429).json({ error: 'Vimeo is rate limiting requests. Please wait a minute and try again.' });
        }
        return res.status(500).json({ error: error.message || 'Failed to enable video playback' });
      }
    }

    // Method Not Allowed
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
  } catch (error: any) {
    console.error(`Vimeo operation failed:`, error);
    return res.status(500).json({ error: error.message || 'Vimeo operation failed' });
  }
}

/**
 * @async
 * @function dispatchStripe
 * @description Dispatches Stripe-related API requests.
 * @param {string} action - The action to dispatch the request to.
 * @param {NextApiRequest} req - The Next.js API request object.
 * @param {NextApiResponse} res - The Next.js API response object.
 * @returns {Promise<void>}
 */
async function dispatchStripe(
  action: string,
  req: NextApiRequest,
  res: NextApiResponse
) {
  // Extract parameters from request headers
  const pid = req.headers['x-user-id'] as string;
  const hash = req.headers['x-verification-hash'] as string;
  const host = req.headers['x-host'] as string;
  const deviceFingerprint = req.headers['x-device-fingerprint'] as string;

  // Validate required parameters (Standard Auth Check)
  if (!pid || !hash || !host || !deviceFingerprint) {
    // For now, loose auth check or assume called by authorized app
    // But standard dispatch pattern checks headers
    // Since this is a manager app, we should probably check headers
    // But for now let's just warn or allow. The `dispatchAuth` enforces it.
    // Let's enforce it to match pattern.
    if (!pid) return res.status(400).json({ error: 'Missing x-user-id header' });
  }


  /* OIDC Token Extraction */
  let oidcToken = req.headers['x-vercel-oidc-token'] as string;
  if (!oidcToken && process.env.NODE_ENV === 'development') {
    oidcToken = process.env.VERCEL_OIDC_TOKEN!;
  }
  const appRole = (req as any).userRole || process.env.DEFAULT_GUEST_ROLE_ARN!;


  try {
    switch (action) {
      case 'config': {
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }
        const publishableKey = process.env.STRIPE_PUBLISHABLE_KEY || '';
        return res.status(200).json({ publishableKey });
      }
      case 'create': {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }
        const { aid, pid: createPid, amount: createAmount, currency, description, cart, summaryString, skuSummary, eventCode, eventName, payerEmail, anonymousHeartGift, subEvent } = req.body;
        if (!aid || !createPid || !createAmount || !currency || !description) {
          return res.status(400).json({ error: "Missing required parameters (aid, pid, amount, currency, description)" });
        }
        const stripeExtraMetadata: Record<string, string> = {};
        if (anonymousHeartGift === true) {
          stripeExtraMetadata.heartGift = 'true';
          if (typeof payerEmail === 'string' && payerEmail.trim()) {
            stripeExtraMetadata.payerEmail = payerEmail.trim();
          }
          if (typeof subEvent === 'string' && subEvent.trim()) {
            stripeExtraMetadata.subEvent = subEvent.trim();
          }
        }
        const createResult = await stripeCreatePaymentIntent(
          aid,
          createPid,
          String(createAmount),
          currency,
          description,
          Object.keys(stripeExtraMetadata).length > 0 ? stripeExtraMetadata : undefined,
        );
        if (cart != null && summaryString != null && skuSummary != null && eventCode != null) {
          try {
            await putOfferingTransaction({
              paymentIntentId: createResult.id,
              pid: createPid,
              eventCode,
              amount: parseInt(String(createAmount), 10),
              currency,
              description,
              cart,
              summaryString,
              skuSummary,
              eventName: eventName || undefined,
              payerEmail: payerEmail || undefined,
              anonymousHeartGift: anonymousHeartGift === true ? true : undefined,
              subEvent: typeof subEvent === 'string' && subEvent.trim() ? subEvent.trim() : undefined,
            }, appRole, oidcToken);
          } catch (txErr: any) {
            console.error('[STRIPE] Failed to put offering-transactions record:', txErr);
          }
        }
        const publishableKey = process.env.STRIPE_PUBLISHABLE_KEY || '';
        return res.status(200).json({ ...createResult, publishableKey });
      }

      case 'update': {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }
        const { paymentIntentId, amount: updateAmount } = req.body;

        if (!paymentIntentId || !updateAmount) {
          return res.status(400).json({ error: "Missing required parameters (paymentIntentId, amount)" });
        }
        const updateResult = await stripeUpdatePaymentIntent(paymentIntentId, updateAmount);
        return res.status(200).json(updateResult);
      }

      case 'refund':
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }
        const { pid: studentId, offeringIntent, amount, aid } = req.body;
        if (!studentId || !offeringIntent) {
          return res.status(400).json({ error: "Missing required parameters (pid, offeringIntent)" });
        }

        console.log(`[STRIPE] Processing refund for ${studentId}, intent ${offeringIntent}`);

        // 1. Process Refund
        const refund = await import('./stripe').then(m => m.stripeCreateRefund(offeringIntent, amount));

        // 2. Update offering-transactions record (refund-aware)
        if (refund.status === 'succeeded' || refund.status === 'pending') {
          try {
            const pi = await import('./stripe').then(m => m.stripeRetrievePaymentIntent(offeringIntent));
            const totalAmount = pi.amount ?? 0;
            const thisRefundCents = refund.amount ?? (amount ? Number(amount) : totalAmount);
            await updateOfferingTransactionRefund(offeringIntent, thisRefundCents, totalAmount, appRole, oidcToken);
          } catch (txErr: any) {
            console.error('[STRIPE] Failed to update offering-transactions for refund:', txErr);
          }
          try {
            await import('./stripe').then(m => m.sendRefundEmail(studentId, aid || 'refund-manager', undefined, offeringIntent, undefined, appRole, oidcToken));
          } catch (emailErr) {
            console.error("[STRIPE] Refund succeeded but email failed:", emailErr);
          }
        }

        return res.status(200).json({ success: true, refund });

      case 'retrieve':
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }
        const { id: piId } = req.query;
        // Note: dispatch.ts usually extracts ID from URL as second param to dispatchStripe if structured api/stripe/[action]/[id]
        // But dispatchStripe signature is (action, req, res). 
        // Let's check how dispatch calls it: `return await dispatchStripe(stripeAction, req, res);`
        // So `id` is not passed. We must rely on query params or body.
        // For GET, we use query params. 

        if (!piId || typeof piId !== 'string') {
          return res.status(400).json({ error: "Missing required parameter: id" });
        }

        const pi = await import('./stripe').then(m => m.stripeRetrievePaymentIntent(piId));
        return res.status(200).json(pi);

      default:
        return res.status(404).json({ error: `Unknown Stripe action: ${action}` });
    }
  } catch (error: any) {
    console.error(`Stripe action ${action} failed:`, error);
    return res.status(500).json({ error: error.message || 'Stripe action failed' });
  }
}

/**
 * @async
 * @function dispatchRefunds
 * @description Dispatches refund-request-related API requests.
 * @param {string} action - The action to dispatch the request to.
 * @param {NextApiRequest} req - The Next.js API request object.
 * @param {NextApiResponse} res - The Next.js API response object.
 * @returns {Promise<void>}
 */
async function dispatchRefunds(
  action: string,
  req: NextApiRequest,
  res: NextApiResponse
) {
  // Extract parameters from request headers
  const pid = req.headers['x-user-id'] as string;
  const hash = req.headers['x-verification-hash'] as string;
  const host = req.headers['x-host'] as string;
  const deviceFingerprint = req.headers['x-device-fingerprint'] as string;

  // Validate required parameters (Standard Auth Check)
  if (!pid || !hash || !host || !deviceFingerprint) {
    if (!pid) return res.status(400).json({ error: 'Missing x-user-id header' });
  }


  /* OIDC Token Extraction */
  let oidcToken = req.headers['x-vercel-oidc-token'] as string;
  if (!oidcToken && process.env.NODE_ENV === 'development') {
    oidcToken = process.env.VERCEL_OIDC_TOKEN!;
  }
  const appRole = (req as any).userRole || process.env.DEFAULT_GUEST_ROLE_ARN!;


  try {
    switch (action) {
      case 'request':
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }

        const { stripePaymentIntent, pid: studentPid, eventCode, subEvent, reason } = req.body;

        if (!stripePaymentIntent || !studentPid || !eventCode || !subEvent || !reason) {
          return res.status(400).json({ error: "Missing required parameters" });
        }

        if (reason.length < 10) {
          return res.status(400).json({ error: "Reason must be at least 10 characters." });
        }

        // Import dynamically to avoid top-level cycles or largeness
        await import('./refunds').then(m => m.createRefundRequest({
          stripePaymentIntent,
          pid: studentPid,
          eventCode,
          subEvent,
          reason,
          requestPid: pid, // Data from header
          host, // Data from header
          roleArn: appRole,
          oidcToken
        }));

        return res.status(200).json({ success: true });

      case 'check':
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }

        const { paymentIntentIds } = req.body;
        if (!Array.isArray(paymentIntentIds)) {
          return res.status(400).json({ error: "paymentIntentIds must be an array" });
        }

        const refundRequests = await import('./refunds').then(m => m.checkRefundRequests(paymentIntentIds, appRole, oidcToken));
        return res.status(200).json({ refundRequests });

      case 'list':
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }

        // Parse query params for pagination
        const limitParam = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;
        const offsetParam = req.query.offset ? parseInt(req.query.offset as string, 10) : 0;

        const refundsData = await import('./refunds').then(m => m.listRefunds(limitParam, offsetParam, appRole, oidcToken));
        return res.status(200).json(refundsData);

      case 'process':
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }

        const { stripePaymentIntent: processIntent, action: processAction } = req.body;
        if (!processIntent || !processAction) {
          return res.status(400).json({ error: "Missing required parameters" });
        }

        if (!['APPROVE', 'DENY'].includes(processAction)) {
          return res.status(400).json({ error: "Invalid action" });
        }

        const result = await import('./refunds').then(m => m.processRefund(processIntent, processAction, pid, host, appRole, oidcToken));
        return res.status(200).json(result);

      default:
        return res.status(404).json({ error: `Unknown Refund action: ${action}` });
    }
  } catch (error: any) {
    console.error(`Refund action ${action} failed:`, error);
    if (error.message && error.message.includes('Condition check failed')) {
      return res.status(409).json({ error: 'Refund request already exists for this payment intent.' });
    }
    return res.status(500).json({ error: error.message || 'Refund action failed' });
  }
}

/**
 * @async
 * @function dispatchTranslate
 * @description Dispatches translate-related API requests (e.g. prompt text from English to other languages).
 */
async function dispatchTranslate(
  action: string,
  req: NextApiRequest,
  res: NextApiResponse
) {
  const pid = req.headers['x-user-id'] as string;
  const hash = req.headers['x-verification-hash'] as string;
  const host = req.headers['x-host'] as string;
  const deviceFingerprint = req.headers['x-device-fingerprint'] as string;

  if (!pid || !hash || !host || !deviceFingerprint) {
    return res.status(400).json({ error: 'Missing required authentication parameters' });
  }

  let oidcToken = req.headers['x-vercel-oidc-token'] as string;
  if (!oidcToken && process.env.NODE_ENV === 'development') {
    oidcToken = process.env.VERCEL_OIDC_TOKEN!;
  }
  const appRole = (req as any).userRole || process.env.DEFAULT_GUEST_ROLE_ARN!;

  try {
    switch (action) {
      case 'prompt': {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }
        const { text: englishText, targetLanguages } = req.body || {};
        if (englishText == null || typeof englishText !== 'string') {
          return res.status(400).json({ error: 'Missing or invalid body: text (string) required' });
        }
        const targetNames = Array.isArray(targetLanguages) && targetLanguages.length > 0
          ? targetLanguages
          : undefined;
        const translations = await translatePromptFromEnglish(englishText, targetNames, appRole, oidcToken);
        return res.status(200).json({
          translations: {
            English: englishText.trim(),
            ...translations,
          },
        });
      }
      default:
        return res.status(404).json({ error: `Unknown translate action: ${action}` });
    }
  } catch (error: any) {
    console.error(`Translate action ${action} failed:`, error);
    return res.status(500).json({ error: error.message || 'Translate action failed' });
  }
}

/**
 * @async
 * @function dispatch
 * @description Dispatches API requests to the appropriate handlers.
 * @param {string[]} slug - The slug from the API request.
 * @param {NextApiRequest} req - The Next.js API request object.
 * @param {NextApiResponse} res - The Next.js API response object.
 * @returns {Promise<void>}
 */
export async function dispatch(
  slug: string[],
  req: NextApiRequest,
  res: NextApiResponse
) {
  const [subsystem, ...rest] = slug;

  console.log("DISPATCH: slug:", slug);

  switch (subsystem) {
    case 'table':
      // Table URLs: /api/table/[resource]/[id]
      const [tableResource, tableId] = rest;
      console.log("DISPATCH: subsystem:", subsystem, "resource:", tableResource, "action:", req.method, "id:", tableId);
      return await dispatchTable(tableResource, tableId, req, res);
    case 'auth':
      // Auth URLs: /api/auth/[action]/[id]
      const [authAction, authId] = rest;
      console.log("DISPATCH: subsystem:", subsystem, "action:", authAction, "id:", authId);
      return await dispatchAuth(authAction, authId, req, res);
    case 'websocket':
      // WebSocket URLs: /api/websocket/[resource]/[action]
      const [websocketResource, websocketAction] = rest;
      console.log("DISPATCH: subsystem:", subsystem, "resource:", websocketResource, "action:", websocketAction);
      return await dispatchWebSocket(websocketResource, websocketAction, undefined, req, res);
    case 'sqs':
      // SQS URLs: /api/sqs/[action]
      const [sqsAction] = rest;
      console.log("DISPATCH: subsystem:", subsystem, "action:", sqsAction);
      return await dispatchSQS(sqsAction, undefined, req, res);
    case 'vimeo':
      // Vimeo URLs: /api/vimeo/videoids (GET) or /api/vimeo/enable (POST)
      const [vimeoResource] = rest;
      console.log("DISPATCH: subsystem:", subsystem, "resource:", vimeoResource, "method:", req.method);
      return await dispatchVimeo(vimeoResource || 'videoids', req, res);
    case 'stripe':
      // Stripe URLs: /api/stripe/[action]
      const [stripeAction] = rest;
      console.log("DISPATCH: subsystem:", subsystem, "action:", stripeAction);
      console.log("DISPATCH: subsystem:", subsystem, "action:", stripeAction);
      return await dispatchStripe(stripeAction, req, res);
    case 'refunds':
      // Refund URLs: /api/refunds/[action]
      const [refundAction] = rest;
      console.log("DISPATCH: subsystem:", subsystem, "action:", refundAction);
      return await dispatchRefunds(refundAction, req, res);
    case 'translate':
      // Translate URLs: /api/translate/[action]
      const [translateAction] = rest;
      console.log("DISPATCH: subsystem:", subsystem, "action:", translateAction);
      return await dispatchTranslate(translateAction, req, res);
    case 'offering':
      // Offering URLs: /api/offering/[action] e.g. /api/offering/complete
      const [offeringAction] = rest;
      console.log("DISPATCH: subsystem:", subsystem, "action:", offeringAction);
      return await dispatchOffering(offeringAction, req, res);
    case 'audio':
      // Audio URLs: /api/audio/[action] e.g. /api/audio/playback-url
      const [audioAction] = rest;
      console.log("DISPATCH: subsystem:", subsystem, "action:", audioAction);
      return await dispatchAudio(audioAction, req, res);
    case 'activity':
      // Activity URLs: /api/activity/[action] e.g. /api/activity/registration
      const [activityAction] = rest;
      console.log("DISPATCH: subsystem:", subsystem, "action:", activityAction);
      return await dispatchActivity(activityAction, req, res);
    case 'unsubscribe':
      // Unsubscribe URLs: /api/unsubscribe/[action] e.g. /api/unsubscribe/status
      const [unsubscribeAction] = rest;
      console.log("DISPATCH: subsystem:", subsystem, "action:", unsubscribeAction);
      return await dispatchUnsubscribe(unsubscribeAction, req, res);
    case 'mantra':
      // Mantra URLs: /api/mantra/[action] e.g. /api/mantra/totals
      const [mantraAction] = rest;
      console.log("DISPATCH: subsystem:", subsystem, "action:", mantraAction);
      return await dispatchMantra(mantraAction, req, res);
    case 'deploy':
      // Deploy URLs: /api/deploy/[action] e.g. /api/deploy/version (the version badge)
      const [deployAction] = rest;
      console.log("DISPATCH: subsystem:", subsystem, "action:", deployAction);
      return await dispatchDeploy(deployAction, req, res);
    default:
      return res.status(404).json({ error: `Unknown subsystem: ${subsystem}` });
  }
}

/**
 * @async
 * @function dispatchMantra
 * @description Mantra accumulations combined across the current counter and the legacy counting
 * site. Reads only; the counters themselves are written through the table endpoints. 'personal'
 * acts solely on the request's own pid (x-user-id), so a session cannot reach another practitioner's
 * counts, and neither action returns legacy names or email addresses.
 * @param {string | undefined} action - 'totals' (GET) or 'personal' (GET).
 * @param {NextApiRequest} req - The Next.js API request object.
 * @param {NextApiResponse} res - The Next.js API response object.
 * @returns {Promise<void>}
 */
async function dispatchMantra(
  action: string | undefined,
  req: NextApiRequest,
  res: NextApiResponse
) {
  const pid = req.headers['x-user-id'] as string;
  const hash = req.headers['x-verification-hash'] as string;
  if (!pid || !hash) {
    return res.status(400).json({ error: 'Missing required authentication parameters' });
  }

  let oidcToken = req.headers['x-vercel-oidc-token'] as string;
  if (!oidcToken && process.env.NODE_ENV === 'development') {
    oidcToken = process.env.VERCEL_OIDC_TOKEN!;
  }
  const appRole = (req as any).userRole || process.env.DEFAULT_GUEST_ROLE_ARN!;

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    switch (action) {
      case 'totals': {
        const totals = await getCombinedTotals(appRole, oidcToken);
        return res.status(200).json(totals);
      }
      case 'personal': {
        const merged = await personalMergedCounts(pid, appRole, oidcToken);
        return res.status(200).json(merged || { counts: {}, base: {}, legacy: { max: {}, sum: {} }, legacyIds: [] });
      }
      default:
        return res.status(404).json({ error: `Unknown mantra action: ${action}` });
    }
  } catch (error: any) {
    console.error('DISPATCH: mantra error:', error);
    return res.status(500).json({ error: error.message || 'Mantra request failed' });
  }
}

/**
 * @async
 * @function dispatchUnsubscribe
 * @description Email unsubscribe / re-subscribe for the authenticated participant. Acts only on the
 * request's own pid (x-user-id); there is no id in the URL, so a session cannot reach another record.
 * @param {string | undefined} action - 'status' (GET) or 'set' (POST, body { unsubscribe: boolean }).
 * @param {NextApiRequest} req - The Next.js API request object.
 * @param {NextApiResponse} res - The Next.js API response object.
 * @returns {Promise<void>}
 */
async function dispatchUnsubscribe(
  action: string | undefined,
  req: NextApiRequest,
  res: NextApiResponse
) {
  const appRole = (req as any).userRole || process.env.DEFAULT_GUEST_ROLE_ARN!;
  let oidcToken = req.headers['x-vercel-oidc-token'] as string;
  if (!oidcToken && process.env.NODE_ENV === 'development') {
    oidcToken = process.env.VERCEL_OIDC_TOKEN!;
  }
  const pid = req.headers['x-user-id'] as string;
  if (!pid) return res.status(400).json({ error: 'Missing x-user-id header' });

  try {
    switch (action) {
      case 'status': {
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }
        return res.status(200).json(await getUnsubscribeStatus(pid, appRole, oidcToken));
      }
      case 'set': {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }
        const unsubscribe = req.body?.unsubscribe;
        if (typeof unsubscribe !== 'boolean') {
          return res.status(400).json({ error: 'Missing or invalid unsubscribe' });
        }
        return res.status(200).json(await setUnsubscribe(pid, unsubscribe, appRole, oidcToken));
      }
      default:
        return res.status(404).json({ error: `Unknown unsubscribe action: ${action}` });
    }
  } catch (error: any) {
    console.error(`Unsubscribe operation failed:`, error);
    return res.status(500).json({ error: error.message || 'Unsubscribe operation failed' });
  }
}

/**
 * @async
 * @function dispatchActivity
 * @description Records activity log entries for the authenticated participant (see docs/ACTIVITY_LOG.md).
 * Clients only say what happened; the server verifies it against the participant's own record.
 * @param {string | undefined} action - The activity action (e.g. 'registration').
 * @param {NextApiRequest} req - The Next.js API request object.
 * @param {NextApiResponse} res - The Next.js API response object.
 * @returns {Promise<void>}
 */
async function dispatchActivity(
  action: string | undefined,
  req: NextApiRequest,
  res: NextApiResponse
) {
  const appRole = (req as any).userRole || process.env.DEFAULT_GUEST_ROLE_ARN!;
  let oidcToken = req.headers['x-vercel-oidc-token'] as string;
  if (!oidcToken && process.env.NODE_ENV === 'development') {
    oidcToken = process.env.VERCEL_OIDC_TOKEN!;
  }
  const pid = req.headers['x-user-id'] as string;

  try {
    switch (action) {
      case 'registration': {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }
        const eventCode = req.body?.eventCode;
        if (!pid) return res.status(400).json({ error: 'Missing x-user-id header' });
        if (typeof eventCode !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(eventCode)) {
          return res.status(400).json({ error: 'Missing or invalid eventCode' });
        }
        const result = await recordRegistration(pid, eventCode, appRole, oidcToken);
        return res.status(200).json({ result });
      }
      default:
        return res.status(404).json({ error: `Unknown activity action: ${action}` });
    }
  } catch (error: any) {
    console.error(`Activity operation failed:`, error);
    return res.status(500).json({ error: error.message || 'Activity operation failed' });
  }
}

/**
 * @async
 * @function dispatchOffering
 * @description Dispatches offering-related API requests (complete flow after Stripe success).
 */
async function dispatchOffering(
  action: string | undefined,
  req: NextApiRequest,
  res: NextApiResponse
) {
  const appRole = (req as any).userRole || process.env.DEFAULT_GUEST_ROLE_ARN!;
  let oidcToken = req.headers['x-vercel-oidc-token'] as string;
  if (!oidcToken && process.env.NODE_ENV === 'development') {
    oidcToken = process.env.VERCEL_OIDC_TOKEN!;
  }

  try {
    switch (action) {
      case 'complete': {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }
        const { paymentIntentId, pid, eventCode, cart, subEventNames, mockPayment, skipStudentHistory } = req.body;
        if (!paymentIntentId || !pid || !eventCode || !Array.isArray(cart)) {
          return res.status(400).json({ error: 'Missing required parameters (paymentIntentId, pid, eventCode, cart)' });
        }
        const subEvents = Array.isArray(subEventNames) ? subEventNames : [];
        await completeOffering(paymentIntentId, pid, eventCode, cart, subEvents, {
          mockPayment: mockPayment === true,
          skipStudentHistory: skipStudentHistory === true,
        }, appRole, oidcToken);
        return res.status(200).json({ success: true });
      }
      case 'mock-create': {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
        }
        const { pid, amount, currency, description, cart, summaryString, skuSummary, eventCode, eventName, payerEmail } = req.body;
        if (!pid || !amount || !currency || !description || !eventCode || !Array.isArray(cart)) {
          return res.status(400).json({
            error: 'Missing required parameters (pid, amount, currency, description, eventCode, cart)'
          });
        }
        const mockId = `pi_mock_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        await putOfferingTransaction({
          paymentIntentId: mockId,
          pid,
          eventCode,
          amount: parseInt(String(amount), 10),
          currency,
          description,
          cart,
          summaryString: summaryString || '',
          skuSummary: Array.isArray(skuSummary) ? skuSummary : [],
          eventName: eventName || undefined,
          payerEmail: payerEmail || undefined,
        }, appRole, oidcToken);
        return res.status(200).json({ id: mockId });
      }
      default:
        return res.status(404).json({ error: `Unknown offering action: ${action}` });
    }
  } catch (error: any) {
    console.error(`Offering action ${action} failed:`, error);
    return res.status(500).json({ error: error.message || 'Offering complete failed' });
  }
}
/**
 * @async
 * @function dispatchAudio
 * @description Dispatches teaching-audio API requests.
 *
 * The middleware has already run checkAccess, so the caller's identity (host/pid/hash) is
 * established. What happens here is the authorization the video path never had: eligibility
 * is re-evaluated server-side for the exact object requested.
 */
async function dispatchAudio(
  action: string | undefined,
  req: NextApiRequest,
  res: NextApiResponse
) {
  const pid = req.headers['x-user-id'] as string;
  const hash = req.headers['x-verification-hash'] as string;
  const host = req.headers['x-host'] as string;
  const deviceFingerprint = req.headers['x-device-fingerprint'] as string;
  if (!pid || !hash || !host || !deviceFingerprint) {
    return res.status(400).json({ error: 'Missing required authentication parameters' });
  }

  let oidcToken = req.headers['x-vercel-oidc-token'] as string;
  if (!oidcToken && process.env.NODE_ENV === 'development') {
    oidcToken = process.env.VERCEL_OIDC_TOKEN!;
  }
  const appRole = (req as any).userRole || process.env.DEFAULT_GUEST_ROLE_ARN!;

  try {
    switch (action) {
      case 'playback-url': {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          return res.status(405).json({ error: 'Method Not Allowed' });
        }
        const { aid, subEvent, index, language } = req.body || {};
        const entitlement = await resolveAudioEntitlement({
          pid,
          aid: String(aid ?? ''),
          subEvent: String(subEvent ?? ''),
          index: Number(index),
          language: String(language ?? ''),
          appRole,
          oidcToken,
        });

        if (!entitlement.allowed) {
          // The reason stays in the logs. Returning it would let a caller distinguish
          // "not eligible" from "does not exist" and map out the whole library.
          console.log('AUDIO DENIED:', { pid, aid, subEvent, index, language, reason: entitlement.reason });
          return res.status(403).json({ error: 'AUDIO_NOT_ENTITLED' });
        }

        const { url, expiresAt } = signAudioUrl(entitlement.asset.key, pid);
        return res.status(200).json({
          url,
          expiresAt,
          durationSec: entitlement.asset.durationSec,
          bytes: entitlement.asset.bytes,
          language,
        });
      }
      default:
        return res.status(404).json({ error: `Unknown audio action: ${action}` });
    }
  } catch (error: any) {
    console.error(`Audio action ${action} failed:`, error);
    return res.status(500).json({ error: error.message || 'Audio action failed' });
  }
}
