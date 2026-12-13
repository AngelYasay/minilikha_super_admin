export const PERSON_SYNC_CONFIG = {
  bead: {
    orgName: 'Bead Charms',
    tables: {
      staff: {
        idColumn: 'id',
        fieldMap: {
          staff: {
            sourceId: 'id',
            staffCode: 'id',
            name: 'name',
            email: 'email',
            phone: 'phone',
            role: 'role',
            status: 'status',
            photo: 'avatar',
            hired: 'created_at',
          },
        },
      },
      customers: {
        idColumn: 'id',
        fieldMap: {
          customers: {
            sourceId: 'id',
            name: 'name',
            email: 'email',
            phone: 'phone',
          },
        },
      },
    },
  },
  crochet: {
    orgName: 'Crochet Products',
    tables: {
      staff_management: {
        idColumn: 'staff_id',
        fieldMap: {
          staff: {
            sourceId: 'staff_id',
            staffCode: 'staff_code',
            name: 'full_name',
            email: 'email',
            phone: 'contact_number',
            address: 'staff_address',
            role: 'position',
          },
        },
      },
      customer_management: {
        idColumn: 'customer_id',
        fieldMap: {
          customers: {
            sourceId: 'customer_id',
            name: 'customer_name',
            email: 'customer_email',
            phone: 'customer_number',
            orders: 'total_orders',
            total: 'total_spent',
            lastOrder: 'last_order',
          },
        },
      },
    },
  },
  clay: {
    orgName: 'Clay Figurines',
    tables: {
      staff: {
        idColumn: 'staff_id',
        fieldMap: {
          staff: {
            sourceId: 'staff_id',
            staffCode: 'staff_id',
            name: 'full_name',
            email: 'email',
            phone: 'phone_number',
            role: 'position',
            status: 'employment_status',
            hired: 'created_at',
          },
        },
      },
      customers: {
        idColumn: 'id',
        fieldMap: {
          customers: {
            sourceId: 'id',
            name: 'full_name',
            email: 'email',
            phone: 'phone_number',
          },
        },
      },
    },
  },
}
