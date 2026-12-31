#!/usr/bin/env python3
"""
@file utils/build_mantra_link_map.py
@copyright Robert E. Taylor, Extropic Systems, 2026
@license MIT
@description Build the curated map joining a participant to the records they still hold on the
legacy mantra counting site, and store it as a single item in the config table.

Both counters are live, so one practitioner may hold a record in each. The dashboard combines them,
and needs to be told which records belong together and how to combine them:

  max  the dashboard record was seeded from the legacy record during the port, so the two share a
       history. The larger of the two stands; adding them would count the ported baseline twice.
  sum  the records have no shared history, typically a second account opened on the old site after
       the port by someone who could not recover their original login. The counts are disjoint.

Which of the two applies is decided by the port's own fingerprint: it copied createdAt across, so a
seeded pair carries an identical createdAt. A pair whose counts match exactly is also seeded, which
catches the records the port did not flag.

Records already migrated into a dashboard record carry mergedIntoPid and are left out entirely:
their counts now live in both tables, so linking them again would double them.

Candidates matched by email or name rather than by mid are reviewed by a person before they are
written. Pass --review-file to supply the reviewed decisions.

Usage:
    # Show what would be written, and list the matches needing review
    python build_mantra_link_map.py --dry-run

    # Write the map, accepting only mid-based links
    python build_mantra_link_map.py --mid-only

    # Write the map including reviewed email/name links
    python build_mantra_link_map.py --review-file reviewed.json
"""

import argparse
import json
import os
import sys
from typing import Any, Dict, List, Optional

import boto3
from dotenv import load_dotenv

load_dotenv()

AWS_REGION = os.getenv('AWS_REGION', 'us-east-1')
AWS_PROFILE = os.getenv('AWS_PROFILE', 'slsupport')
LEGACY_TABLE = os.getenv('MANTRA_COUNT_TABLE')
CURRENT_TABLE = os.getenv('NEW_MANTRA_COUNT_TABLE')
STUDENT_TABLE = os.getenv('STUDENT_TABLE')
CONFIG_TABLE = os.getenv('CONFIG_TABLE')

LINK_MAP_KEY = 'mantraLegacyLinkMap'

# Legacy column -> mantra id. Verified against the ported data: of the 120 possible permutations
# this is the only one that both matches the ported records and never leaves a ported value above
# the legacy value it came from.
FIELD_MAP = {
    'mcount': 'medicine-buddha',
    'c1count': 'seven-line-supplication',
    'c2count': 'condensed-supplication-tara',
    'c3count': 'pacifying-turmoil-mamos',
    'c4count': 'condensed-dispelling-obstacles',
}


def require_env() -> None:
    missing = [name for name, value in [
        ('MANTRA_COUNT_TABLE', LEGACY_TABLE),
        ('NEW_MANTRA_COUNT_TABLE', CURRENT_TABLE),
        ('STUDENT_TABLE', STUDENT_TABLE),
        ('CONFIG_TABLE', CONFIG_TABLE),
    ] if not value]
    if missing:
        print(f"ERROR: environment variables must be set: {', '.join(missing)}")
        sys.exit(1)


def scan(table_name: str, **kwargs) -> List[Dict[str, Any]]:
    """Scan a whole table, following pagination."""
    session = boto3.Session(profile_name=AWS_PROFILE, region_name=AWS_REGION)
    table = session.resource('dynamodb').Table(table_name)
    items: List[Dict[str, Any]] = []
    start_key = None
    while True:
        params = dict(kwargs)
        if start_key:
            params['ExclusiveStartKey'] = start_key
        response = table.scan(**params)
        items.extend(response.get('Items', []))
        start_key = response.get('LastEvaluatedKey')
        if not start_key:
            return items


def num(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def normalize_email(value: Any) -> str:
    return (value or '').strip().lower()


def full_name(record: Dict[str, Any]) -> str:
    return f"{record.get('first', '') or ''} {record.get('last', '') or ''}".strip().lower()


def classify(legacy_row: Dict[str, Any], current_row: Dict[str, Any]) -> str:
    """'max' when the dashboard record was seeded from this legacy record, else 'sum'."""
    legacy_created = str(legacy_row.get('createdAt') or '')[:10]
    current_created = str(current_row.get('createdAt') or '')[:10]
    if legacy_created and legacy_created == current_created:
        return 'max'
    counts = current_row.get('counts') or {}
    if all(num(counts.get(mantra_id)) == num(legacy_row.get(field))
           for field, mantra_id in FIELD_MAP.items()):
        return 'max'
    return 'sum'


def build(review: Optional[Dict[str, str]], mid_only: bool):
    """Return (links, review_needed). links maps pid -> [{legacyId, rule}]."""
    participants = scan(STUDENT_TABLE, ProjectionExpression='id,mid,email,#f,#l',
                        ExpressionAttributeNames={'#f': 'first', '#l': 'last'})
    legacy_rows = {row['id']: row for row in scan(LEGACY_TABLE)}
    current_rows = {row['id']: row for row in scan(CURRENT_TABLE)}

    by_pid = {p['id']: p for p in participants}
    links: Dict[str, List[Dict[str, str]]] = {}
    claimed = set()

    # A participant's own mid is the authoritative join, and needs no review.
    for pid, participant in by_pid.items():
        mid = participant.get('mid')
        if pid in current_rows and mid in legacy_rows and not legacy_rows[mid].get('mergedIntoPid'):
            links.setdefault(pid, []).append(
                {'legacyId': mid, 'rule': classify(legacy_rows[mid], current_rows[pid])})
            claimed.add(mid)

    # Everything else is a candidate: a legacy record whose email or name points at someone who
    # holds a dashboard record. These are people who lost a login and started again, so the join is
    # a judgement call and is only applied once a person has signed it off.
    by_email: Dict[str, str] = {}
    by_name: Dict[str, str] = {}
    for pid in current_rows:
        participant = by_pid.get(pid)
        if not participant:
            continue
        if participant.get('email'):
            by_email[normalize_email(participant['email'])] = pid
        if full_name(participant):
            by_name[full_name(participant)] = pid

    review_needed = []
    for legacy_id, row in legacy_rows.items():
        if legacy_id in claimed or row.get('mergedIntoPid'):
            continue
        pid = by_email.get(normalize_email(row.get('email'))) \
            or by_name.get(str(row.get('name', '')).strip().lower())
        if not pid:
            continue
        rule = classify(row, current_rows[pid])
        entry = {
            'legacyId': legacy_id,
            'pid': pid,
            'rule': rule,
            'legacyName': str(row.get('name', '')),
            'legacyEmail': row.get('email', ''),
            'participantName': f"{by_pid[pid].get('first', '')} {by_pid[pid].get('last', '')}".strip(),
            'matchedBy': 'email' if normalize_email(row.get('email')) in by_email else 'name',
            'legacyTotal': sum(num(row.get(f)) for f in FIELD_MAP),
            'decision': (review or {}).get(legacy_id, 'PENDING'),
        }
        review_needed.append(entry)
        if not mid_only and entry['decision'] == 'APPROVED':
            links.setdefault(pid, []).append({'legacyId': legacy_id, 'rule': rule})

    return links, review_needed


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--dry-run', action='store_true',
                        help='Show what would be written without writing it')
    parser.add_argument('--mid-only', action='store_true',
                        help='Accept only mid-based links; skip every reviewed candidate')
    parser.add_argument('--review-file', type=str,
                        help='JSON mapping legacyId -> APPROVED|REJECTED for email/name candidates')
    parser.add_argument('--write-review', type=str,
                        help='Write the candidates needing review to this path and exit')
    args = parser.parse_args()

    require_env()

    review = None
    if args.review_file:
        with open(args.review_file, 'r', encoding='utf-8') as handle:
            review = json.load(handle)

    links, review_needed = build(review, args.mid_only)

    if args.write_review:
        with open(args.write_review, 'w', encoding='utf-8') as handle:
            json.dump(review_needed, handle, indent=1, ensure_ascii=False)
        print(f"Wrote {len(review_needed)} candidates to {args.write_review}")
        return

    rules = [entry['rule'] for entries in links.values() for entry in entries]
    pending = [c for c in review_needed if c['decision'] == 'PENDING']
    print(f"participants linked : {len(links)}")
    print(f"legacy records linked: {len(rules)}  (max {rules.count('max')}, sum {rules.count('sum')})")
    print(f"candidates still PENDING (not linked): {len(pending)}")
    for candidate in pending:
        print(f"   {candidate['legacyName'][:24]:26} -> {candidate['participantName'][:24]:26}"
              f" by {candidate['matchedBy']:6} {candidate['legacyTotal']:>9,} [{candidate['rule']}]")

    if args.dry_run:
        print("\nDRY RUN - nothing written")
        return

    session = boto3.Session(profile_name=AWS_PROFILE, region_name=AWS_REGION)
    session.resource('dynamodb').Table(CONFIG_TABLE).put_item(Item={
        'key': LINK_MAP_KEY,
        'links': links,
        'reviewedAt': __import__('datetime').datetime.now(
            __import__('datetime').timezone.utc).isoformat().replace('+00:00', 'Z'),
    })
    print(f"\nWrote {LINK_MAP_KEY} to the config table")


if __name__ == '__main__':
    main()
