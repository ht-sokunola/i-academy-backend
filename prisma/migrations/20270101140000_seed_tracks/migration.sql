-- The academy's standard tracks. The first four are active; the rest wait as inactive.
-- Runs once per database, so later edits in the portal stand. A track whose name is already taken
-- is left as it is.
INSERT INTO "tracks" ("id", "name", "description", "status", "syllabus", "created_at", "updated_at")
SELECT gen_random_uuid(), t."name", t."description", t."status"::"TrackStatus", t."syllabus"::jsonb,
       -- Lists show the newest first, so the first track here gets the latest time.
       now() - t."position" * interval '1 second', now()
FROM (VALUES
  (1, 'A+ (IT Ops)', 'Set up, support and repair the devices, operating systems and networks a workplace depends on. The starting point for a career in IT support and operations.', 'ACTIVE', $json$[
  {
    "title": "Mobile devices",
    "description": "Laptops, phones and tablets: parts, connections, accessories and keeping them in sync."
  },
  {
    "title": "Networking basics",
    "description": "Ports, protocols, Wi-Fi, addressing and setting up a small office network."
  },
  {
    "title": "Hardware",
    "description": "Cables, memory, storage, motherboards, power supplies and printers: choosing, fitting and upgrading them."
  },
  {
    "title": "Virtualisation and cloud computing",
    "description": "Virtual machines, cloud service models and running desktops from the cloud."
  },
  {
    "title": "Hardware and network troubleshooting",
    "description": "A step-by-step method for finding and fixing faults in devices, displays, printers and connections."
  },
  {
    "title": "Operating systems",
    "description": "Installing, configuring and managing Windows, macOS, Linux and mobile systems, including the command line."
  },
  {
    "title": "Security essentials",
    "description": "Protecting devices and accounts, removing malware and securing a home or small office network."
  },
  {
    "title": "Software troubleshooting",
    "description": "Fixing slow systems, failed starts, app crashes and common security symptoms."
  },
  {
    "title": "Operational procedures",
    "description": "Documentation, change management, backups, safety, remote support and dealing with users professionally."
  }
]$json$),
  (2, 'Network+', 'Design, build, run and troubleshoot wired and wireless networks of any size.', 'ACTIVE', $json$[
  {
    "title": "Networking concepts",
    "description": "The OSI model, ports and protocols, network devices, topologies, cabling and IP addressing."
  },
  {
    "title": "Network implementation",
    "description": "Routing, switching, VLANs, wireless networks and physical installation."
  },
  {
    "title": "Network operations",
    "description": "Documentation, monitoring, disaster recovery, and services such as DHCP and DNS."
  },
  {
    "title": "Network security",
    "description": "Access control, common attacks, segmentation and hardening devices."
  },
  {
    "title": "Network troubleshooting",
    "description": "A method for diagnosing cabling, service, performance and wireless problems, and the tools to do it."
  }
]$json$),
  (3, 'Security+', 'Recognise threats, protect systems and respond to incidents. The core skills for a first job in cyber security.', 'ACTIVE', $json$[
  {
    "title": "General security concepts",
    "description": "Security controls, confidentiality, integrity and availability, zero trust, change management and cryptography."
  },
  {
    "title": "Threats, vulnerabilities and mitigations",
    "description": "Who attacks and why, how they get in, signs of an attack and how to reduce the risk."
  },
  {
    "title": "Security architecture",
    "description": "Securing cloud, on-site and hybrid systems, protecting data, and planning for resilience and recovery."
  },
  {
    "title": "Security operations",
    "description": "Hardening, asset and vulnerability management, monitoring, identity and access, and incident response."
  },
  {
    "title": "Security programme management",
    "description": "Policies, risk management, suppliers, compliance, audits and security awareness."
  }
]$json$),
  (4, 'Cloud+', 'Plan, deploy, secure and run cloud services across different providers.', 'ACTIVE', $json$[
  {
    "title": "Cloud architecture",
    "description": "Service models, availability, storage, networking, containers, virtualisation and cost."
  },
  {
    "title": "Deployment",
    "description": "Deployment models and strategies, migration, and provisioning resources with code."
  },
  {
    "title": "Operations",
    "description": "Monitoring, scaling, backup and recovery, and managing the life of cloud resources."
  },
  {
    "title": "Cloud security",
    "description": "Identity and access, vulnerability management, compliance, and protecting workloads and data."
  },
  {
    "title": "DevOps fundamentals",
    "description": "Version control, CI/CD pipelines, automation and working with APIs."
  },
  {
    "title": "Cloud troubleshooting",
    "description": "Finding and fixing deployment, network, performance and security problems."
  }
]$json$),
  (5, 'Tech+', 'A first look at technology for complete beginners: how computers, software, data and security fit together.', 'INACTIVE', $json$[
  {
    "title": "IT concepts",
    "description": "How computers process, store and measure data."
  },
  {
    "title": "Infrastructure",
    "description": "Devices, components, storage, and basic networking."
  },
  {
    "title": "Applications and software",
    "description": "Operating systems, everyday software and web browsers."
  },
  {
    "title": "Software development concepts",
    "description": "Programming languages, logic and how programs are built."
  },
  {
    "title": "Data and databases",
    "description": "Why data matters and how databases organise it."
  },
  {
    "title": "Security basics",
    "description": "Safe habits, passwords, and protecting devices and information."
  }
]$json$),
  (6, 'Linux+', 'Administer Linux systems: users, services, security, scripting and containers.', 'INACTIVE', $json$[
  {
    "title": "System management",
    "description": "Boot process, storage, packages, devices and network configuration."
  },
  {
    "title": "Services and user management",
    "description": "Users, groups, processes, scheduled jobs, services and containers."
  },
  {
    "title": "Linux security",
    "description": "Permissions, authentication, firewalls and hardening."
  },
  {
    "title": "Automation and scripting",
    "description": "Shell scripts, Git and configuration as code."
  },
  {
    "title": "Linux troubleshooting",
    "description": "Diagnosing storage, network, performance and access problems."
  }
]$json$),
  (7, 'Server+', 'Install, manage and secure physical and virtual servers in a data centre or office.', 'INACTIVE', $json$[
  {
    "title": "Server hardware",
    "description": "Racking, power, storage, RAID and hardware maintenance."
  },
  {
    "title": "Server administration",
    "description": "Installing operating systems, server roles, virtualisation, scripting and licensing."
  },
  {
    "title": "Server security and disaster recovery",
    "description": "Physical and data security, hardening, backups and recovery."
  },
  {
    "title": "Server troubleshooting",
    "description": "Resolving hardware, storage, system, network and security faults."
  }
]$json$),
  (8, 'Project+', 'Plan and deliver small and medium IT projects on time and within budget.', 'INACTIVE', $json$[
  {
    "title": "Project management concepts",
    "description": "Roles, methods, schedules, change control, risk, quality and communication."
  },
  {
    "title": "Project life cycle",
    "description": "The work of each phase, from discovery and initiation to closing."
  },
  {
    "title": "Tools and documentation",
    "description": "Charts, logs, dashboards, and collaboration and reporting tools."
  },
  {
    "title": "IT and governance for projects",
    "description": "Security, compliance, and infrastructure and software concepts a project manager needs."
  }
]$json$),
  (9, 'Data+', 'Collect, analyse and present data so that people can make decisions with it.', 'INACTIVE', $json$[
  {
    "title": "Data concepts and environments",
    "description": "Data types, structures, databases and file formats."
  },
  {
    "title": "Data acquisition and preparation",
    "description": "Gathering, cleaning, combining and transforming data."
  },
  {
    "title": "Data analysis",
    "description": "Statistics, queries and choosing the right kind of analysis."
  },
  {
    "title": "Visualisation and reporting",
    "description": "Choosing charts, building dashboards and writing reports."
  },
  {
    "title": "Data governance",
    "description": "Quality, privacy, access and retention."
  }
]$json$),
  (10, 'CySA+', 'Monitor systems, hunt for threats and respond to incidents as a security analyst.', 'INACTIVE', $json$[
  {
    "title": "Security operations",
    "description": "Logs, indicators of malicious activity, threat intelligence and threat hunting."
  },
  {
    "title": "Vulnerability management",
    "description": "Scanning, interpreting results, prioritising and fixing weaknesses."
  },
  {
    "title": "Incident response and management",
    "description": "Attack frameworks, and detecting, containing and recovering from incidents."
  },
  {
    "title": "Reporting and communication",
    "description": "Explaining vulnerabilities and incidents to technical and business audiences."
  }
]$json$),
  (11, 'PenTest+', 'Plan and carry out authorised security tests, and report what they find.', 'INACTIVE', $json$[
  {
    "title": "Engagement management",
    "description": "Scope, permission, legal limits, ethics and reporting."
  },
  {
    "title": "Reconnaissance and enumeration",
    "description": "Gathering information about an authorised target."
  },
  {
    "title": "Vulnerability discovery and analysis",
    "description": "Finding weaknesses and confirming which are real."
  },
  {
    "title": "Attacks and exploits",
    "description": "How network, web, cloud, wireless and social attacks work in a controlled test."
  },
  {
    "title": "Post-exploitation and lateral movement",
    "description": "Showing the impact of a weakness, then cleaning up and restoring systems."
  }
]$json$),
  (12, 'SecurityX', 'Advanced security for experienced practitioners who design and lead security across an organisation.', 'INACTIVE', $json$[
  {
    "title": "Governance, risk and compliance",
    "description": "Security programmes, risk, regulation and threat modelling."
  },
  {
    "title": "Security architecture",
    "description": "Designing resilient systems across cloud, on-site and hybrid environments."
  },
  {
    "title": "Security engineering",
    "description": "Identity, endpoint, network, hardware and cryptographic controls, and automation."
  },
  {
    "title": "Security operations",
    "description": "Monitoring, threat hunting, and analysing and responding to incidents."
  }
]$json$)
) AS t ("position", "name", "description", "status", "syllabus")
WHERE NOT EXISTS (
  SELECT 1 FROM "tracks" e WHERE lower(trim(e."name")) = lower(t."name")
);
