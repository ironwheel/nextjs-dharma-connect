#!/usr/bin/env python3
"""
Seed the student dashboard's year sub-section titles for the Video and Audio Recording
Libraries (controlTitleVideos<year> and controlTitleAudio<year>) for a new year.

Each title is copied from the previous year's prompt in every language it exists in, with
the year swapped, so existing translations carry over. Existing prompts are left alone
unless --overwrite is given.

The dashboard lists a year's sub-section only once it has recordings, unless the year is in
ALWAYS_LISTED_MEDIA_YEARS (apps/student-dashboard/pages/index.tsx). Run this for the coming
year and add it there so the (initially empty) sub-section has a title.

Usage:
    python utils/add_media_year_prompts.py --year 2027 --profile slsupport --dryrun
    python utils/add_media_year_prompts.py --year 2027 --profile slsupport

Then refresh the dashboard prompt cache (the script prints the commands).
"""

import argparse
import os

import boto3
from boto3.dynamodb.conditions import Attr

AWS_REGION = os.environ.get("AWS_REGION", "us-east-1")
DEFAULT_PROMPTS_TABLE = os.environ.get("DYNAMODB_TABLE_PROMPTS", "csf.prompts")
DASHBOARD_AID = "dashboard"
BASES = ("controlTitleVideos", "controlTitleAudio")


def titles_for(table, name):
    """All languages of one dashboard prompt, as {language: text}."""
    found = {}
    kwargs = {"FilterExpression": Attr("prompt").eq(f"{DASHBOARD_AID}-{name}")}
    while True:
        response = table.scan(**kwargs)
        for item in response.get("Items", []):
            found[item["language"]] = item["text"]
        if "LastEvaluatedKey" not in response:
            return found
        kwargs["ExclusiveStartKey"] = response["LastEvaluatedKey"]


def main():
    parser = argparse.ArgumentParser(
        description="Seed Video/Audio Recording Library year titles for a new year.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__.split("Usage:")[-1],
    )
    parser.add_argument("--year", type=int, required=True, help="The new year, e.g. 2027")
    parser.add_argument("--table", default=DEFAULT_PROMPTS_TABLE)
    parser.add_argument("--profile", help="AWS profile, e.g. slsupport")
    parser.add_argument("--region", default=AWS_REGION)
    parser.add_argument("--overwrite", action="store_true",
                        help="Replace prompts that already exist (default: leave them alone)")
    parser.add_argument("--dryrun", action="store_true", help="Show what would be written")
    args = parser.parse_args()

    session = (boto3.Session(profile_name=args.profile, region_name=args.region)
               if args.profile else boto3.Session(region_name=args.region))
    table = session.resource("dynamodb").Table(args.table)
    prev, new = str(args.year - 1), str(args.year)

    print(f"Prompts table: {args.table}{'  (DRYRUN)' if args.dryrun else ''}\n")
    written = 0
    for base in BASES:
        source = titles_for(table, f"{base}{prev}")
        if not source:
            print(f"  none found - no {DASHBOARD_AID}-{base}{prev} prompts in {args.table}")
        for language, text in sorted(source.items()):
            key = f"{DASHBOARD_AID}-{base}{new}"
            existing = table.get_item(Key={"prompt": key, "language": language}).get("Item")
            if existing and not args.overwrite:
                print(f"  skip   {key} [{language}]  (exists; use --overwrite to replace)")
                continue
            if args.dryrun:
                print(f"  WOULD  {key} [{language}]  {text.replace(prev, new)!r}")
            else:
                table.put_item(Item={"prompt": key, "language": language,
                                     "aid": DASHBOARD_AID, "text": text.replace(prev, new)})
                print(f"  wrote  {key} [{language}]")
            written += 1

    print(f"\n{written} prompt row(s) {'would be ' if args.dryrun else ''}written.")
    if not args.dryrun and written:
        print("\nNow refresh the dashboard prompt cache so the dashboard can see them:")
        for base in BASES:
            print(f"  python utils/refresh_prompts_student_dashboard_cache.py "
                  f"--aid {DASHBOARD_AID} --tier 1 --prompt {base}{new}")


if __name__ == "__main__":
    main()
