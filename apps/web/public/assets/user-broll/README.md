# User B-roll Library

Put reusable B-roll images, GIFs, or clips in this folder and register them in
`manifest.json`. These assets are checked before brand assets, Google Images,
Brave Images, reaction GIFs, and generated B-roll.

Example:

```json
{
  "assets": [
    {
      "file": "linkedin-connection-request.png",
      "title": "LinkedIn connection request screenshot",
      "triggers": [
        "linkedin connection request",
        "connection request",
        "recruiter outreach",
        "hiring manager"
      ],
      "avoid": ["layoff"],
      "priority": 90,
      "source": "manual screenshot",
      "sourceUrl": ""
    }
  ]
}
```

Supported file types: `png`, `jpg`, `jpeg`, `webp`, `gif`, `mp4`, `webm`, and
`mov`.

Good manual assets for this project:

- LinkedIn connection request / recruiter DM / profile page screenshots
- Job portal, ATS rejection, application status, calendar invite screenshots
- Coding interview laptop, LeetCode-style problem, whiteboard, IDE scenes
- Video interview call, screen-share panic, webcam-on meeting scenes
- Offer letter, salary negotiation, lowball compensation screenshots
- Company news screenshots for layoffs, hiring freezes, and OA/interview changes
- Meme reaction images or clips with no hardcoded dialogue text
