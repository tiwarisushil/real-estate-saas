import bcrypt from "bcryptjs";
import { Organization } from "../models/Organization";
import { Project } from "../models/Project";
import { Role } from "../models/Role";
import { Tower } from "../models/Tower";
import { Property } from "../models/Property";
import { Lead } from "../models/Lead";
import { Customer } from "../models/Customer";
import { User } from "../models/User";
import { ensureLeadStatuses } from "../modules/leadStatus/leadStatus.defaults";
import { ensureVocabulary } from "../modules/vocabulary/vocabulary.defaults";

const DEMO_ORG_SLUG = "demo-builders";
const DEMO_ADMIN_EMAIL = "admin@demobuilders.com";
const DEMO_PASSWORD = "Admin@123";

const LEAD_SEEDS = [
  { firstName: "Rahul", lastName: "Sharma", phone: "9810000001", source: "website", status: "new", priority: "hot" },
  { firstName: "Priya", lastName: "Nair", phone: "9810000002", source: "facebook", status: "contacted", priority: "warm" },
  { firstName: "Amit", lastName: "Verma", phone: "9810000003", source: "referral", status: "qualified", priority: "hot" },
  { firstName: "Sneha", lastName: "Patel", phone: "9810000004", source: "walk_in", status: "site_visit_scheduled", priority: "warm" },
  { firstName: "Vikram", lastName: "Singh", phone: "9810000005", source: "google_ads", status: "site_visit_done", priority: "hot" },
  { firstName: "Anita", lastName: "Desai", phone: "9810000006", source: "whatsapp", status: "negotiation", priority: "hot" },
  { firstName: "Rohit", lastName: "Kumar", phone: "9810000007", source: "broker", status: "booking", priority: "warm" },
  { firstName: "Meera", lastName: "Iyer", phone: "9810000008", source: "campaign", status: "lost", priority: "cold" },
  { firstName: "Karan", lastName: "Malhotra", phone: "9810000009", source: "website", status: "new", priority: "medium" },
  { firstName: "Divya", lastName: "Reddy", phone: "9810000010", source: "manual", status: "contacted", priority: "warm" },
  { firstName: "Arjun", lastName: "Mehta", phone: "9810000011", source: "referral", status: "qualified", priority: "hot" },
  { firstName: "Pooja", lastName: "Gupta", phone: "9810000012", source: "facebook", status: "new", priority: "cold" },
  { firstName: "Sanjay", lastName: "Rao", phone: "9810000013", source: "walk_in", status: "negotiation", priority: "warm" },
  { firstName: "Neha", lastName: "Joshi", phone: "9810000014", source: "google_ads", status: "contacted", priority: "medium" },
  { firstName: "Manish", lastName: "Bhat", phone: "9810000015", source: "website", status: "junk", priority: "cold" },
] as const;

export async function seedDemoOrganization(): Promise<void> {
  const orgAdminRole = await Role.findOne({ organization: null, slug: "org_admin" });
  const salesExecRole = await Role.findOne({ organization: null, slug: "sales_executive" });
  if (!orgAdminRole || !salesExecRole) {
    throw new Error("System roles missing — seed roles before the demo org");
  }

  const org = await Organization.findOneAndUpdate(
    { slug: DEMO_ORG_SLUG },
    {
      $setOnInsert: {
        name: "Demo Builders",
        slug: DEMO_ORG_SLUG,
        email: "contact@demobuilders.com",
        phone: "9800000000",
        city: "Bengaluru",
        state: "Karnataka",
        subscriptionPlan: "pro",
        maxUsers: 25,
      },
    },
    { upsert: true, new: true }
  );

  // The demo records below reference status, source and type keys, so the pipeline and
  // pick-lists have to exist first.
  await ensureLeadStatuses(org._id.toString());
  await ensureVocabulary(org._id.toString());

  let admin = await User.findOne({ email: DEMO_ADMIN_EMAIL });
  if (!admin) {
    admin = await User.create({
      organization: org._id,
      email: DEMO_ADMIN_EMAIL,
      passwordHash: await bcrypt.hash(DEMO_PASSWORD, 10),
      firstName: "Demo",
      lastName: "Admin",
      role: orgAdminRole._id,
      status: "active",
    });
    console.log(`Demo org admin created: ${DEMO_ADMIN_EMAIL} / ${DEMO_PASSWORD}`);
  }

  let salesExec = await User.findOne({ email: "sales@demobuilders.com" });
  if (!salesExec) {
    salesExec = await User.create({
      organization: org._id,
      email: "sales@demobuilders.com",
      passwordHash: await bcrypt.hash(DEMO_PASSWORD, 10),
      firstName: "Sales",
      lastName: "Executive",
      role: salesExecRole._id,
      status: "active",
      createdBy: admin._id,
    });
  }

  if ((await Project.countDocuments({ organization: org._id })) > 0) {
    console.log("Demo projects already exist — skipping project/lead seed");
    return;
  }

  const [sunrise, greenValley] = await Project.create([
    {
      organization: org._id,
      name: "Sunrise Heights",
      slug: "sunrise-heights",
      projectTypes: ["residential"],
      description: "Premium 2 & 3 BHK apartments with clubhouse and rooftop amenities.",
      city: "Bengaluru",
      state: "Karnataka",
      status: "under_construction",
      totalArea: 250000,
      priceRange: { min: 6500000, max: 12500000 },
      amenities: ["Clubhouse", "Swimming Pool", "Gym", "Kids Play Area"],
      blocks: ["Block A", "Block B"],
      manager: admin._id,
      createdBy: admin._id,
    },
    {
      organization: org._id,
      name: "Green Valley Villas",
      slug: "green-valley-villas",
      projectTypes: ["villa", "plotted"],
      description: "Gated villa community with private gardens.",
      city: "Bengaluru",
      state: "Karnataka",
      status: "upcoming",
      totalArea: 400000,
      priceRange: { min: 18000000, max: 32000000 },
      amenities: ["Gated Security", "Landscaped Gardens", "Jogging Track"],
      manager: admin._id,
      createdBy: admin._id,
    },
  ]);

  const towerA = await Tower.create({
    project: sunrise._id,
    name: "Tower A",
    block: "Block A",
    totalFloors: 10,
    unitsPerFloor: 4,
  });

  // Two buyers so the sold and booked units have someone attached, the way the app now
  // requires whenever a unit moves into a buyer-holding status.
  const [meera, arjun] = await Customer.insertMany([
    {
      organization: org._id,
      firstName: "Meera",
      lastName: "Iyer",
      phone: "9845012345",
      email: "meera.iyer@example.com",
      city: "Bengaluru",
      kycStatus: "verified",
      createdBy: admin._id,
    },
    {
      organization: org._id,
      firstName: "Arjun",
      lastName: "Reddy",
      phone: "9845098765",
      email: "arjun.reddy@example.com",
      city: "Bengaluru",
      kycStatus: "submitted",
      createdBy: admin._id,
    },
  ]);

  const units = [];
  for (let floor = 1; floor <= 10; floor += 1) {
    for (let unit = 1; unit <= 4; unit += 1) {
      const isTwoBhk = unit <= 2;
      const status = floor <= 2 ? "sold" : floor <= 4 ? "booked" : "available";
      const buyer = status === "sold" ? meera._id : status === "booked" ? arjun._id : null;
      units.push({
        organization: org._id,
        project: sunrise._id,
        tower: towerA._id,
        block: "Block A",
        unitNumber: `A-${floor}0${unit}`,
        floor,
        propertyType: "flat",
        category: "residential",
        bedrooms: isTwoBhk ? 2 : 3,
        bathrooms: 2,
        carpetArea: isTwoBhk ? 950 : 1250,
        superBuiltUpArea: isTwoBhk ? 1240 : 1620,
        priceRange: isTwoBhk ? { min: 6500000, max: 7200000 } : { min: 9500000, max: 10400000 },
        status,
        buyer,
        ...(buyer
          ? { booking: { bookedAt: new Date(), bookingAmount: isTwoBhk ? 200000 : 350000, soldBy: salesExec._id } }
          : {}),
      });
    }
  }
  await Property.insertMany(units);
  await Tower.updateOne({ _id: towerA._id }, { $set: { totalUnits: units.length } });
  await Project.updateOne({ _id: sunrise._id }, { $set: { totalUnits: units.length } });

  await Lead.insertMany(
    LEAD_SEEDS.map((lead, index) => ({
      ...lead,
      organization: org._id,
      project: index % 3 === 0 ? greenValley._id : sunrise._id,
      email: `${lead.firstName.toLowerCase()}@example.com`,
      budget: { min: 5000000, max: 12000000 },
      assignedTo: index % 2 === 0 ? salesExec._id : admin._id,
      createdBy: admin._id,
    }))
  );

  console.log(`Demo data seeded: 2 projects, ${units.length} units, ${LEAD_SEEDS.length} leads`);
}
