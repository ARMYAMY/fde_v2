// Re-read the session account and live target on every list, count and decision.
export const requestTargets = `
      FROM access_requests r
      JOIN users applicant ON applicant.id=r.applicant_id
      JOIN users actor ON actor.id=? AND actor.status='approved' AND actor.must_change_password=0
      LEFT JOIN customer_groups g ON r.object_type='customer' AND g.id=r.object_id
      LEFT JOIN customer_master_profiles profile ON profile.customer_group_id=g.id
      LEFT JOIN projects p ON r.object_type='project' AND p.id=r.object_id
        AND p.status IN ('active','on_hold','completed')
`;
