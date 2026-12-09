export type Json =
    | string
    | number
    | boolean
    | null
    | { [key: string]: Json | undefined }
    | Json[]

export interface Database {
    public: {
        Tables: {
            clients: {
                Row: {
                    address: string | null
                    id: string
                    lat: number | null
                    last_visit_date: string | null
                    lng: number | null
                    name: string
                    purchase_contact: string | null
                    status: string | null
                    zone: string | null
                    created_by: string | null
                    pending_seller_email: string | null
                    created_at: string
                    updated_at: string
                    rut: string | null
                    credit_days: number
                    phone: string | null
                    email: string | null
                    notes: string | null
                    giro: string | null
                    doctor_specialty: string | null
                    scanner_type: string | null
                    printer_type: string | null
                    implant_systems: string | null
                    laboratory_partner: string | null
                    comuna: string | null
                    office: string | null
                    lead_score: number | null
                    requires_discount_approval: boolean
                }
                Insert: {
                    address?: string | null
                    id?: string
                    lat?: number | null
                    last_visit_date?: string | null
                    lng?: number | null
                    name: string
                    purchase_contact?: string | null
                    status?: string | null
                    zone?: string | null
                    pending_seller_email?: string | null
                    created_at?: string
                    updated_at?: string
                    rut?: string | null
                    credit_days?: number
                    phone?: string | null
                    email?: string | null
                    notes?: string | null
                    giro?: string | null
                    doctor_specialty?: string | null
                    scanner_type?: string | null
                    printer_type?: string | null
                    implant_systems?: string | null
                    laboratory_partner?: string | null
                    comuna?: string | null
                    office?: string | null
                    lead_score?: number | null
                    requires_discount_approval?: boolean
                }
                Update: {
                    address?: string | null
                    id?: string
                    lat?: number | null
                    last_visit_date?: string | null
                    lng?: number | null
                    name?: string
                    purchase_contact?: string | null
                    status?: string | null
                    zone?: string | null
                    pending_seller_email?: string | null
                    created_at?: string
                    updated_at?: string
                    rut?: string | null
                    credit_days?: number
                    phone?: string | null
                    email?: string | null
                    notes?: string | null
                    giro?: string | null
                    doctor_specialty?: string | null
                    scanner_type?: string | null
                    printer_type?: string | null
                    implant_systems?: string | null
                    laboratory_partner?: string | null
                    comuna?: string | null
                    office?: string | null
                    lead_score?: number | null
                    requires_discount_approval?: boolean
                }
            }
            client_followup_settings: {
                Row: {
                    id: string
                    active_warning_days: number
                    active_critical_days: number
                    prospect_warning_days: number
                    prospect_critical_days: number
                    pool_reassignment_days: number
                    quotation_loss_days: number
                    updated_at: string
                    updated_by: string | null
                }
                Insert: {
                    id?: string
                    active_warning_days?: number
                    active_critical_days?: number
                    prospect_warning_days?: number
                    prospect_critical_days?: number
                    pool_reassignment_days?: number
                    quotation_loss_days?: number
                    updated_at?: string
                    updated_by?: string | null
                }
                Update: {
                    id?: string
                    active_warning_days?: number
                    active_critical_days?: number
                    prospect_warning_days?: number
                    prospect_critical_days?: number
                    pool_reassignment_days?: number
                    quotation_loss_days?: number
                    updated_at?: string
                    updated_by?: string | null
                }
            }
            inventory: {
                Row: {
                    allow_sale_without_stock: boolean
                    category: string | null
                    created_at: string | null
                    demo_available: boolean | null
                    id: string
                    is_service_item: boolean | null
                    last_stock_reviewed_at: string | null
                    last_stock_reviewed_by: string | null
                    min_stock_alert: number
                    name: string
                    price: number | null
                    sku: string | null
                    stock_qty: number | null
                    supplier_id: string | null
                    target_coverage_days: number
                }
                Insert: {
                    allow_sale_without_stock?: boolean
                    category?: string | null
                    created_at?: string | null
                    demo_available?: boolean | null
                    id?: string
                    is_service_item?: boolean | null
                    last_stock_reviewed_at?: string | null
                    last_stock_reviewed_by?: string | null
                    min_stock_alert?: number
                    name: string
                    price?: number | null
                    sku?: string | null
                    stock_qty?: number | null
                    supplier_id?: string | null
                    target_coverage_days?: number
                }
                Update: {
                    allow_sale_without_stock?: boolean
                    category?: string | null
                    created_at?: string | null
                    demo_available?: boolean | null
                    id?: string
                    is_service_item?: boolean | null
                    last_stock_reviewed_at?: string | null
                    last_stock_reviewed_by?: string | null
                    min_stock_alert?: number
                    name?: string
                    price?: number | null
                    sku?: string | null
                    stock_qty?: number | null
                    supplier_id?: string | null
                    target_coverage_days?: number
                }
            }
            inventory_movements: {
                Row: {
                    created_at: string
                    direction: string
                    id: string
                    inventory_id: string
                    movement_type: string
                    order_id: string | null
                    order_item_id: string | null
                    performed_by: string | null
                    qty: number
                    reason_code: string
                    reason_note: string | null
                    shipment_id: string | null
                    source_id: string | null
                    source_table: string | null
                    stock_after: number
                    stock_before: number
                    unit_price_snapshot: number | null
                }
                Insert: {
                    created_at?: string
                    direction: string
                    id?: string
                    inventory_id: string
                    movement_type: string
                    order_id?: string | null
                    order_item_id?: string | null
                    performed_by?: string | null
                    qty: number
                    reason_code: string
                    reason_note?: string | null
                    shipment_id?: string | null
                    source_id?: string | null
                    source_table?: string | null
                    stock_after: number
                    stock_before: number
                    unit_price_snapshot?: number | null
                }
                Update: {
                    created_at?: string
                    direction?: string
                    id?: string
                    inventory_id?: string
                    movement_type?: string
                    order_id?: string | null
                    order_item_id?: string | null
                    performed_by?: string | null
                    qty?: number
                    reason_code?: string
                    reason_note?: string | null
                    shipment_id?: string | null
                    source_id?: string | null
                    source_table?: string | null
                    stock_after?: number
                    stock_before?: number
                    unit_price_snapshot?: number | null
                }
            }
            loan_kits: {
                Row: {
                    created_at: string
                    created_by: string
                    id: string
                    kit_name: string
                    kit_number: string
                    notes: string | null
                    status: string
                    updated_at: string
                }
                Insert: {
                    created_at?: string
                    created_by: string
                    id?: string
                    kit_name: string
                    kit_number: string
                    notes?: string | null
                    status?: string
                    updated_at?: string
                }
                Update: {
                    created_at?: string
                    created_by?: string
                    id?: string
                    kit_name?: string
                    kit_number?: string
                    notes?: string | null
                    status?: string
                    updated_at?: string
                }
            }
            kit_loan_requests: {
                Row: {
                    cancel_note: string | null
                    cancelled_at: string | null
                    cancelled_by: string | null
                    client_id: string
                    client_name_snapshot: string
                    delivered_at: string | null
                    delivered_by: string | null
                    delivery_address_snapshot: string
                    delivery_lat_snapshot: number
                    delivery_lng_snapshot: number
                    delivery_note: string | null
                    due_at: string | null
                    extension_count: number
                    id: string
                    kit_id: string
                    kit_name_snapshot: string
                    kit_number_snapshot: string
                    last_extended_at: string | null
                    request_note: string | null
                    requested_at: string
                    requested_days: number
                    requester_id: string
                    return_condition: string | null
                    return_note: string | null
                    returned_at: string | null
                    returned_by: string | null
                    status: string
                    updated_at: string
                }
                Insert: {
                    cancel_note?: string | null
                    cancelled_at?: string | null
                    cancelled_by?: string | null
                    client_id: string
                    client_name_snapshot: string
                    delivered_at?: string | null
                    delivered_by?: string | null
                    delivery_address_snapshot: string
                    delivery_lat_snapshot: number
                    delivery_lng_snapshot: number
                    delivery_note?: string | null
                    due_at?: string | null
                    extension_count?: number
                    id?: string
                    kit_id: string
                    kit_name_snapshot: string
                    kit_number_snapshot: string
                    last_extended_at?: string | null
                    request_note?: string | null
                    requested_at?: string
                    requested_days: number
                    requester_id: string
                    return_condition?: string | null
                    return_note?: string | null
                    returned_at?: string | null
                    returned_by?: string | null
                    status?: string
                    updated_at?: string
                }
                Update: {
                    cancel_note?: string | null
                    cancelled_at?: string | null
                    cancelled_by?: string | null
                    client_id?: string
                    client_name_snapshot?: string
                    delivered_at?: string | null
                    delivered_by?: string | null
                    delivery_address_snapshot?: string
                    delivery_lat_snapshot?: number
                    delivery_lng_snapshot?: number
                    delivery_note?: string | null
                    due_at?: string | null
                    extension_count?: number
                    id?: string
                    kit_id?: string
                    kit_name_snapshot?: string
                    kit_number_snapshot?: string
                    last_extended_at?: string | null
                    request_note?: string | null
                    requested_at?: string
                    requested_days?: number
                    requester_id?: string
                    return_condition?: string | null
                    return_note?: string | null
                    returned_at?: string | null
                    returned_by?: string | null
                    status?: string
                    updated_at?: string
                }
            }
            inbound_shipments: {
                Row: {
                    created_at: string
                    created_by: string
                    departure_date: string | null
                    eta_date: string | null
                    id: string
                    notes: string | null
                    origin_city: string
                    origin_country: string
                    status: string
                    supplier_name: string
                    tracking_number: string | null
                    transport_mode: string
                    updated_at: string
                }
                Insert: {
                    created_at?: string
                    created_by: string
                    departure_date?: string | null
                    eta_date?: string | null
                    id?: string
                    notes?: string | null
                    origin_city: string
                    origin_country: string
                    status?: string
                    supplier_name: string
                    tracking_number?: string | null
                    transport_mode: string
                    updated_at?: string
                }
                Update: {
                    created_at?: string
                    created_by?: string
                    departure_date?: string | null
                    eta_date?: string | null
                    id?: string
                    notes?: string | null
                    origin_city?: string
                    origin_country?: string
                    status?: string
                    supplier_name?: string
                    tracking_number?: string | null
                    transport_mode?: string
                    updated_at?: string
                }
            }
            inbound_shipment_items: {
                Row: {
                    id: string
                    product_id: string | null
                    product_name_snapshot: string
                    qty: number
                    shipment_id: string
                    sku_snapshot: string
                }
                Insert: {
                    id?: string
                    product_id?: string | null
                    product_name_snapshot: string
                    qty: number
                    shipment_id: string
                    sku_snapshot: string
                }
                Update: {
                    id?: string
                    product_id?: string | null
                    product_name_snapshot?: string
                    qty?: number
                    shipment_id?: string
                    sku_snapshot?: string
                }
            }
            product_requests: {
                Row: {
                    closed_at: string | null
                    created_at: string
                    current_stock_snapshot: number
                    id: string
                    linked_shipment_id: string | null
                    manager_note: string | null
                    needed_by_date: string | null
                    priority: string
                    product_id: string | null
                    product_name_snapshot: string
                    reason_type: string
                    request_note: string | null
                    requested_qty: number
                    requester_id: string
                    sku_snapshot: string
                    status: string
                    updated_at: string
                }
                Insert: {
                    closed_at?: string | null
                    created_at?: string
                    current_stock_snapshot?: number
                    id?: string
                    linked_shipment_id?: string | null
                    manager_note?: string | null
                    needed_by_date?: string | null
                    priority?: string
                    product_id?: string | null
                    product_name_snapshot: string
                    reason_type: string
                    request_note?: string | null
                    requested_qty: number
                    requester_id: string
                    sku_snapshot: string
                    status?: string
                    updated_at?: string
                }
                Update: {
                    closed_at?: string | null
                    created_at?: string
                    current_stock_snapshot?: number
                    id?: string
                    linked_shipment_id?: string | null
                    manager_note?: string | null
                    needed_by_date?: string | null
                    priority?: string
                    product_id?: string | null
                    product_name_snapshot?: string
                    reason_type?: string
                    request_note?: string | null
                    requested_qty?: number
                    requester_id?: string
                    sku_snapshot?: string
                    status?: string
                    updated_at?: string
                }
            }
            size_change_requests: {
                Row: {
                    cancel_note: string | null
                    cancelled_at: string | null
                    cancelled_by: string | null
                    client_address_snapshot: string | null
                    client_comuna_snapshot: string | null
                    client_id: string
                    client_name_snapshot: string
                    client_rut_snapshot: string | null
                    close_note: string | null
                    closed_at: string | null
                    closed_by: string | null
                    created_at: string
                    created_by: string
                    exchange_completed_successfully: boolean
                    folio: number
                    id: string
                    request_comment: string | null
                    return_products_collected: boolean
                    seller_id: string
                    seller_name_snapshot: string
                    sent_at: string | null
                    sent_by: string | null
                    sent_note: string | null
                    status: string
                    updated_at: string
                }
                Insert: {
                    cancel_note?: string | null
                    cancelled_at?: string | null
                    cancelled_by?: string | null
                    client_address_snapshot?: string | null
                    client_comuna_snapshot?: string | null
                    client_id: string
                    client_name_snapshot: string
                    client_rut_snapshot?: string | null
                    close_note?: string | null
                    closed_at?: string | null
                    closed_by?: string | null
                    created_at?: string
                    created_by: string
                    exchange_completed_successfully?: boolean
                    folio?: never
                    id?: string
                    request_comment?: string | null
                    return_products_collected?: boolean
                    seller_id: string
                    seller_name_snapshot: string
                    sent_at?: string | null
                    sent_by?: string | null
                    sent_note?: string | null
                    status?: string
                    updated_at?: string
                }
                Update: {
                    cancel_note?: string | null
                    cancelled_at?: string | null
                    cancelled_by?: string | null
                    client_address_snapshot?: string | null
                    client_comuna_snapshot?: string | null
                    client_id?: string
                    client_name_snapshot?: string
                    client_rut_snapshot?: string | null
                    close_note?: string | null
                    closed_at?: string | null
                    closed_by?: string | null
                    created_at?: string
                    created_by?: string
                    exchange_completed_successfully?: boolean
                    folio?: never
                    id?: string
                    request_comment?: string | null
                    return_products_collected?: boolean
                    seller_id?: string
                    seller_name_snapshot?: string
                    sent_at?: string | null
                    sent_by?: string | null
                    sent_note?: string | null
                    status?: string
                    updated_at?: string
                }
            }
            size_change_request_items: {
                Row: {
                    created_at: string
                    id: string
                    line_total: number
                    product_id: string
                    product_name_snapshot: string
                    qty: number
                    request_id: string
                    sku_snapshot: string
                    unit_price: number
                }
                Insert: {
                    created_at?: string
                    id?: string
                    line_total: number
                    product_id: string
                    product_name_snapshot: string
                    qty: number
                    request_id: string
                    sku_snapshot: string
                    unit_price: number
                }
                Update: {
                    created_at?: string
                    id?: string
                    line_total?: number
                    product_id?: string
                    product_name_snapshot?: string
                    qty?: number
                    request_id?: string
                    sku_snapshot?: string
                    unit_price?: number
                }
            }
            profiles: {
                Row: {
                    email: string | null
                    id: string
                    role: string | null
                    zone: string | null
                    status: string | null
                    full_name: string | null
                }
                Insert: {
                    email?: string | null
                    id: string
                    role?: string | null
                    zone?: string | null
                    status?: string | null
                    full_name?: string | null
                }
                Update: {
                    email?: string | null
                    id?: string
                    role?: string | null
                    zone?: string | null
                    status?: string | null
                    full_name?: string | null
                }
            }
            suppliers: {
                Row: {
                    address: string | null
                    city: string | null
                    contact_name: string | null
                    country: string | null
                    created_at: string
                    created_by: string
                    email: string
                    id: string
                    name: string
                    notes: string | null
                    phone: string | null
                    preferred_currency: string | null
                    status: string
                    tax_id: string | null
                    updated_at: string
                }
                Insert: {
                    address?: string | null
                    city?: string | null
                    contact_name?: string | null
                    country?: string | null
                    created_at?: string
                    created_by: string
                    email: string
                    id?: string
                    name: string
                    notes?: string | null
                    phone?: string | null
                    preferred_currency?: string | null
                    status?: string
                    tax_id?: string | null
                    updated_at?: string
                }
                Update: {
                    address?: string | null
                    city?: string | null
                    contact_name?: string | null
                    country?: string | null
                    created_at?: string
                    created_by?: string
                    email?: string
                    id?: string
                    name?: string
                    notes?: string | null
                    phone?: string | null
                    preferred_currency?: string | null
                    status?: string
                    tax_id?: string | null
                    updated_at?: string
                }
            }
            supplier_payables: {
                Row: {
                    created_at: string
                    created_by: string
                    currency: string
                    description: string
                    due_date: string
                    id: string
                    issue_date: string
                    notes: string | null
                    paid_amount: number
                    reference_number: string | null
                    status: string
                    supplier_id: string
                    total_amount: number
                    updated_at: string
                    updated_by: string | null
                }
                Insert: {
                    created_at?: string
                    created_by: string
                    currency?: string
                    description: string
                    due_date: string
                    id?: string
                    issue_date?: string
                    notes?: string | null
                    paid_amount?: number
                    reference_number?: string | null
                    status?: string
                    supplier_id: string
                    total_amount?: number
                    updated_at?: string
                    updated_by?: string | null
                }
                Update: {
                    created_at?: string
                    created_by?: string
                    currency?: string
                    description?: string
                    due_date?: string
                    id?: string
                    issue_date?: string
                    notes?: string | null
                    paid_amount?: number
                    reference_number?: string | null
                    status?: string
                    supplier_id?: string
                    total_amount?: number
                    updated_at?: string
                    updated_by?: string | null
                }
            }
            purchase_orders: {
                Row: {
                    created_at: string
                    created_by: string
                    currency: string
                    email_error: string | null
                    email_status: string
                    folio: number
                    general_notes: string | null
                    id: string
                    issued_at: string
                    needed_by_date: string | null
                    pdf_storage_path: string | null
                    sent_at: string | null
                    sent_by: string | null
                    status: string
                    subtotal: number
                    supplier_email_snapshot: string
                    supplier_id: string
                    supplier_name_snapshot: string
                    total_amount: number
                    total_discount: number
                    updated_at: string
                }
                Insert: {
                    created_at?: string
                    created_by: string
                    currency: string
                    email_error?: string | null
                    email_status?: string
                    folio?: number
                    general_notes?: string | null
                    id?: string
                    issued_at?: string
                    needed_by_date?: string | null
                    pdf_storage_path?: string | null
                    sent_at?: string | null
                    sent_by?: string | null
                    status?: string
                    subtotal?: number
                    supplier_email_snapshot: string
                    supplier_id: string
                    supplier_name_snapshot: string
                    total_amount?: number
                    total_discount?: number
                    updated_at?: string
                }
                Update: {
                    created_at?: string
                    created_by?: string
                    currency?: string
                    email_error?: string | null
                    email_status?: string
                    folio?: number
                    general_notes?: string | null
                    id?: string
                    issued_at?: string
                    needed_by_date?: string | null
                    pdf_storage_path?: string | null
                    sent_at?: string | null
                    sent_by?: string | null
                    status?: string
                    subtotal?: number
                    supplier_email_snapshot?: string
                    supplier_id?: string
                    supplier_name_snapshot?: string
                    total_amount?: number
                    total_discount?: number
                    updated_at?: string
                }
            }
            purchase_order_items: {
                Row: {
                    discount_amount: number
                    id: string
                    inventory_id: string | null
                    line_notes: string | null
                    line_total: number
                    product_name_snapshot: string
                    purchase_order_id: string
                    qty: number
                    sku_snapshot: string
                    unit_price: number
                }
                Insert: {
                    discount_amount?: number
                    id?: string
                    inventory_id?: string | null
                    line_notes?: string | null
                    line_total: number
                    product_name_snapshot: string
                    purchase_order_id: string
                    qty: number
                    sku_snapshot: string
                    unit_price: number
                }
                Update: {
                    discount_amount?: number
                    id?: string
                    inventory_id?: string | null
                    line_notes?: string | null
                    line_total?: number
                    product_name_snapshot?: string
                    purchase_order_id?: string
                    qty?: number
                    sku_snapshot?: string
                    unit_price?: number
                }
            }
            purchase_order_email_logs: {
                Row: {
                    created_at: string
                    error_message: string | null
                    gmail_message_id: string | null
                    gmail_thread_id: string | null
                    id: string
                    purchase_order_id: string
                    sender_email: string
                    sent_at: string | null
                    status: string
                    to_recipients: string[]
                    triggered_by: string
                }
                Insert: {
                    created_at?: string
                    error_message?: string | null
                    gmail_message_id?: string | null
                    gmail_thread_id?: string | null
                    id?: string
                    purchase_order_id: string
                    sender_email: string
                    sent_at?: string | null
                    status: string
                    to_recipients: string[]
                    triggered_by: string
                }
                Update: {
                    created_at?: string
                    error_message?: string | null
                    gmail_message_id?: string | null
                    gmail_thread_id?: string | null
                    id?: string
                    purchase_order_id?: string
                    sender_email?: string
                    sent_at?: string | null
                    status?: string
                    to_recipients?: string[]
                    triggered_by?: string
                }
            }
            visits: {
                Row: {
                    channel: string | null
                    check_in_time: string | null
                    check_out_time: string | null
                    check_out_lat: number | null
                    check_out_lng: number | null
                    client_id: string | null
                    doctor_name: string | null
                    duration_minutes: number | null
                    follow_up_task_id: string | null
                    google_event_id: string | null
                    id: string
                    lat: number | null
                    lng: number | null
                    next_action_at: string | null
                    notes: string | null
                    outcome: string | null
                    purpose: string | null
                    sales_rep_id: string | null
                    type: string | null
                    status: string | null
                    title: string | null
                }
                Insert: {
                    channel?: string | null
                    check_in_time?: string | null
                    check_out_time?: string | null
                    check_out_lat?: number | null
                    check_out_lng?: number | null
                    client_id?: string | null
                    doctor_name?: string | null
                    duration_minutes?: number | null
                    follow_up_task_id?: string | null
                    google_event_id?: string | null
                    id?: string
                    lat?: number | null
                    lng?: number | null
                    next_action_at?: string | null
                    notes?: string | null
                    outcome?: string | null
                    purpose?: string | null
                    sales_rep_id?: string | null
                    type?: string | null
                    status?: string | null
                    title?: string | null
                }
                Update: {
                    channel?: string | null
                    check_in_time?: string | null
                    check_out_time?: string | null
                    check_out_lat?: number | null
                    check_out_lng?: number | null
                    client_id?: string | null
                    doctor_name?: string | null
                    duration_minutes?: number | null
                    follow_up_task_id?: string | null
                    google_event_id?: string | null
                    id?: string
                    lat?: number | null
                    lng?: number | null
                    next_action_at?: string | null
                    notes?: string | null
                    outcome?: string | null
                    purpose?: string | null
                    sales_rep_id?: string | null
                    type?: string | null
                    status?: string | null
                    title?: string | null
                }
            }
            delivery_routes: {
                Row: {
                    id: string
                    name: string
                    driver_id: string | null
                    status: string
                    created_at: string
                }
                Insert: {
                    id?: string
                    name: string
                    driver_id?: string | null
                    status?: string
                    created_at?: string
                }
                Update: {
                    id?: string
                    name?: string
                    driver_id?: string | null
                    status?: string
                    created_at?: string
                }
            }
            dispatch_import_batches: {
                Row: {
                    id: string
                    file_name: string
                    uploaded_by: string
                    row_count: number
                    created_at: string
                }
                Insert: {
                    id?: string
                    file_name: string
                    uploaded_by: string
                    row_count: number
                    created_at?: string
                }
                Update: {
                    id?: string
                    file_name?: string
                    uploaded_by?: string
                    row_count?: number
                    created_at?: string
                }
            }
            dispatch_queue_items: {
                Row: {
                    id: string
                    batch_id: string
                    order_id: string
                    client_id: string
                    seller_id: string | null
                    route_id: string | null
                    assigned_driver_id: string | null
                    invoice_number: string
                    client_rut_input: string
                    client_rut_normalized: string
                    order_folio_input: string
                    client_name_snapshot: string
                    client_address_snapshot: string | null
                    client_comuna_snapshot: string | null
                    client_office_snapshot: string | null
                    client_phone_snapshot: string | null
                    client_lat_snapshot: number | null
                    client_lng_snapshot: number | null
                    imported_address_input: string | null
                    address_source: string
                    seller_name_snapshot: string | null
                    seller_email_snapshot: string | null
                    order_total_snapshot: number | null
                    status: string
                    imported_at: string
                    routed_at: string | null
                    delivered_at: string | null
                    cancelled_at: string | null
                    notes: string | null
                }
                Insert: {
                    id?: string
                    batch_id: string
                    order_id: string
                    client_id: string
                    seller_id?: string | null
                    route_id?: string | null
                    assigned_driver_id?: string | null
                    invoice_number: string
                    client_rut_input: string
                    client_rut_normalized: string
                    order_folio_input: string
                    client_name_snapshot: string
                    client_address_snapshot?: string | null
                    client_comuna_snapshot?: string | null
                    client_office_snapshot?: string | null
                    client_phone_snapshot?: string | null
                    client_lat_snapshot?: number | null
                    client_lng_snapshot?: number | null
                    imported_address_input?: string | null
                    address_source?: string
                    seller_name_snapshot?: string | null
                    seller_email_snapshot?: string | null
                    order_total_snapshot?: number | null
                    status?: string
                    imported_at?: string
                    routed_at?: string | null
                    delivered_at?: string | null
                    cancelled_at?: string | null
                    notes?: string | null
                }
                Update: {
                    id?: string
                    batch_id?: string
                    order_id?: string
                    client_id?: string
                    seller_id?: string | null
                    route_id?: string | null
                    assigned_driver_id?: string | null
                    invoice_number?: string
                    client_rut_input?: string
                    client_rut_normalized?: string
                    order_folio_input?: string
                    client_name_snapshot?: string
                    client_address_snapshot?: string | null
                    client_comuna_snapshot?: string | null
                    client_office_snapshot?: string | null
                    client_phone_snapshot?: string | null
                    client_lat_snapshot?: number | null
                    client_lng_snapshot?: number | null
                    imported_address_input?: string | null
                    address_source?: string
                    seller_name_snapshot?: string | null
                    seller_email_snapshot?: string | null
                    order_total_snapshot?: number | null
                    status?: string
                    imported_at?: string
                    routed_at?: string | null
                    delivered_at?: string | null
                    cancelled_at?: string | null
                    notes?: string | null
                }
            }
            route_items: {
                Row: {
                    id: string
                    route_id: string | null
                    order_id: string | null
                    sequence_order: number
                    status: string
                    notes: string | null
                    proof_photo_url: string | null
                    delivered_at: string | null
                    delivered_lat: number | null
                    delivered_lng: number | null
                    created_at: string
                }
                Insert: {
                    id?: string
                    route_id?: string | null
                    order_id?: string | null
                    sequence_order?: number
                    status?: string
                    notes?: string | null
                    proof_photo_url?: string | null
                    delivered_at?: string | null
                    delivered_lat?: number | null
                    delivered_lng?: number | null
                    created_at?: string
                }
                Update: {
                    id?: string
                    route_id?: string | null
                    order_id?: string | null
                    sequence_order?: number
                    status?: string
                    notes?: string | null
                    proof_photo_url?: string | null
                    delivered_at?: string | null
                    delivered_lat?: number | null
                    delivered_lng?: number | null
                    created_at?: string
                }
            }
            orders: {
                Row: {
                    cancelled_at: string | null
                    cancelled_by: string | null
                    cancellation_reason: string | null
                    client_id: string | null
                    courier_marked_at: string | null
                    courier_marked_by: string | null
                    courier_name: string | null
                    created_at: string | null
                    delivery_photo_url: string | null
                    delivery_status: string | null
                    delivered_at: string | null
                    id: string
                    folio: number | null
                    interaction_type: string | null
                    items: Json | null
                    notes: string | null
                    payment_email_error: string | null
                    payment_email_sent_at: string | null
                    payment_email_status: string
                    payment_proof_mime_type: string | null
                    payment_proof_name: string | null
                    payment_proof_path: string | null
                    payment_proof_uploaded_at: string | null
                    quotation_id: string | null
                    route_id: string | null
                    shipment_method: string | null
                    status: string | null
                    tracking_number: string | null
                    total_amount: number | null
                    total_discount: number | null
                    user_id: string | null
                    visit_id: string | null
                }
                Insert: {
                    cancelled_at?: string | null
                    cancelled_by?: string | null
                    cancellation_reason?: string | null
                    client_id?: string | null
                    courier_marked_at?: string | null
                    courier_marked_by?: string | null
                    courier_name?: string | null
                    created_at?: string | null
                    delivery_photo_url?: string | null
                    delivery_status?: string | null
                    delivered_at?: string | null
                    id?: string
                    folio?: number | null
                    interaction_type?: string | null
                    items?: Json | null
                    notes?: string | null
                    payment_email_error?: string | null
                    payment_email_sent_at?: string | null
                    payment_email_status?: string
                    payment_proof_mime_type?: string | null
                    payment_proof_name?: string | null
                    payment_proof_path?: string | null
                    payment_proof_uploaded_at?: string | null
                    quotation_id?: string | null
                    route_id?: string | null
                    shipment_method?: string | null
                    status?: string | null
                    tracking_number?: string | null
                    total_amount?: number | null
                    total_discount?: number | null
                    user_id?: string | null
                    visit_id?: string | null
                }
                Update: {
                    cancelled_at?: string | null
                    cancelled_by?: string | null
                    cancellation_reason?: string | null
                    client_id?: string | null
                    courier_marked_at?: string | null
                    courier_marked_by?: string | null
                    courier_name?: string | null
                    created_at?: string | null
                    delivery_photo_url?: string | null
                    delivery_status?: string | null
                    delivered_at?: string | null
                    id?: string
                    folio?: number | null
                    interaction_type?: string | null
                    items?: Json | null
                    notes?: string | null
                    payment_email_error?: string | null
                    payment_email_sent_at?: string | null
                    payment_email_status?: string
                    payment_proof_mime_type?: string | null
                    payment_proof_name?: string | null
                    payment_proof_path?: string | null
                    payment_proof_uploaded_at?: string | null
                    quotation_id?: string | null
                    route_id?: string | null
                    shipment_method?: string | null
                    status?: string | null
                    tracking_number?: string | null
                    total_amount?: number | null
                    total_discount?: number | null
                    user_id?: string | null
                    visit_id?: string | null
                }
            }
            order_notification_logs: {
                Row: {
                    attachments: Json
                    body_preview: string | null
                    cc_recipients: string[]
                    created_at: string
                    error_message: string | null
                    gmail_message_id: string | null
                    gmail_thread_id: string | null
                    id: string
                    order_id: string
                    request_source: string
                    sender_email: string
                    sender_profile_id: string | null
                    sent_at: string | null
                    status: string
                    subject: string
                    to_recipients: string[]
                    triggered_by: string
                }
                Insert: {
                    attachments?: Json
                    body_preview?: string | null
                    cc_recipients?: string[]
                    created_at?: string
                    error_message?: string | null
                    gmail_message_id?: string | null
                    gmail_thread_id?: string | null
                    id?: string
                    order_id: string
                    request_source: string
                    sender_email: string
                    sender_profile_id?: string | null
                    sent_at?: string | null
                    status?: string
                    subject: string
                    to_recipients: string[]
                    triggered_by: string
                }
                Update: {
                    attachments?: Json
                    body_preview?: string | null
                    cc_recipients?: string[]
                    created_at?: string
                    error_message?: string | null
                    gmail_message_id?: string | null
                    gmail_thread_id?: string | null
                    id?: string
                    order_id?: string
                    request_source?: string
                    sender_email?: string
                    sender_profile_id?: string | null
                    sent_at?: string | null
                    status?: string
                    subject?: string
                    to_recipients?: string[]
                    triggered_by?: string
                }
            }
            order_notification_settings: {
                Row: {
                    excluded_backoffice_emails: string[]
                    id: string
                    include_backoffice_recipients: boolean
                    include_seller_cc: boolean
                    recipient_emails: string[]
                    updated_at: string
                    updated_by: string | null
                }
                Insert: {
                    excluded_backoffice_emails?: string[]
                    id?: string
                    include_backoffice_recipients?: boolean
                    include_seller_cc?: boolean
                    recipient_emails?: string[]
                    updated_at?: string
                    updated_by?: string | null
                }
                Update: {
                    excluded_backoffice_emails?: string[]
                    id?: string
                    include_backoffice_recipients?: boolean
                    include_seller_cc?: boolean
                    recipient_emails?: string[]
                    updated_at?: string
                    updated_by?: string | null
                }
            }
            quotation_order_conversion_logs: {
                Row: {
                    actor_id: string
                    attempt_id: string
                    created_at: string
                    id: string
                    message: string | null
                    metadata: Json
                    order_id: string | null
                    quotation_id: string
                    stage: string
                    status: string
                }
                Insert: {
                    actor_id: string
                    attempt_id: string
                    created_at?: string
                    id?: string
                    message?: string | null
                    metadata?: Json
                    order_id?: string | null
                    quotation_id: string
                    stage: string
                    status: string
                }
                Update: {
                    actor_id?: string
                    attempt_id?: string
                    created_at?: string
                    id?: string
                    message?: string | null
                    metadata?: Json
                    order_id?: string | null
                    quotation_id?: string
                    stage?: string
                    status?: string
                }
            }
            installed_base: {
                Row: {
                    client_id: string | null
                    id: string
                    machine_type: string | null
                    serial_number: string | null
                    warranty_end_date: string | null
                }
                Insert: {
                    client_id?: string | null
                    id?: string
                    machine_type?: string | null
                    serial_number?: string | null
                    warranty_end_date?: string | null
                }
                Update: {
                    client_id?: string | null
                    id?: string
                    machine_type?: string | null
                    serial_number?: string | null
                    warranty_end_date?: string | null
                }
            }
            tasks: {
                Row: {
                    assigned_to: string | null
                    assigned_by: string | null
                    client_id: string | null
                    created_at: string | null
                    description: string | null
                    due_date: string | null
                    end_date: string | null
                    google_calendar_id: string | null
                    google_event_id: string | null
                    google_html_link: string | null
                    id: string
                    status: string | null
                    title: string
                }
                Insert: {
                    assigned_to?: string | null
                    assigned_by?: string | null
                    client_id?: string | null
                    created_at?: string | null
                    description?: string | null
                    due_date?: string | null
                    end_date?: string | null
                    google_calendar_id?: string | null
                    google_event_id?: string | null
                    google_html_link?: string | null
                    id?: string
                    status?: string | null
                    title: string
                }
                Update: {
                    assigned_to?: string | null
                    assigned_by?: string | null
                    client_id?: string | null
                    created_at?: string | null
                    description?: string | null
                    due_date?: string | null
                    end_date?: string | null
                    google_calendar_id?: string | null
                    google_event_id?: string | null
                    google_html_link?: string | null
                    id?: string
                    status?: string | null
                    title?: string
                }
            }
            quotations: {
                Row: {
                    id: string
                    client_id: string | null
                    seller_id: string | null
                    seller_catalog_id: string | null
                    seller_name_snapshot: string | null
                    seller_email_snapshot: string | null
                    source_visit_id: string | null
                    items: Json | null
                    total_amount: number | null
                    payment_terms: Json | null
                    status: string | null
                    sent_at: string | null
                    folio: number | null
                    comments: string | null
                    interaction_type: string | null
                    lost_reason: string | null
                    created_at: string | null
                    items_updated_at: string | null
                }
                Insert: {
                    id?: string
                    client_id?: string | null
                    seller_id?: string | null
                    seller_catalog_id?: string | null
                    seller_name_snapshot?: string | null
                    seller_email_snapshot?: string | null
                    source_visit_id?: string | null
                    items?: Json | null
                    total_amount?: number | null
                    payment_terms?: Json | null
                    status?: string | null
                    sent_at?: string | null
                    folio?: number | null
                    comments?: string | null
                    interaction_type?: string | null
                    lost_reason?: string | null
                    created_at?: string | null
                }
                Update: {
                    id?: string
                    client_id?: string | null
                    seller_id?: string | null
                    seller_catalog_id?: string | null
                    seller_name_snapshot?: string | null
                    seller_email_snapshot?: string | null
                    source_visit_id?: string | null
                    items?: Json | null
                    total_amount?: number | null
                    payment_terms?: Json | null
                    status?: string | null
                    sent_at?: string | null
                    folio?: number | null
                    comments?: string | null
                    interaction_type?: string | null
                    lost_reason?: string | null
                    created_at?: string | null
                }
            }
            quotation_sellers: {
                Row: {
                    active: boolean
                    created_at: string
                    created_by: string | null
                    email: string | null
                    id: string
                    linked_profile_id: string | null
                    name: string
                    updated_at: string
                }
                Insert: {
                    active?: boolean
                    created_at?: string
                    created_by?: string | null
                    email?: string | null
                    id?: string
                    linked_profile_id?: string | null
                    name: string
                    updated_at?: string
                }
                Update: {
                    active?: boolean
                    created_at?: string
                    created_by?: string | null
                    email?: string | null
                    id?: string
                    linked_profile_id?: string | null
                    name?: string
                    updated_at?: string
                }
            }
            lead_message_templates: {
                Row: {
                    id: string
                    name: string
                    channel: 'email' | 'whatsapp' | 'both'
                    subject: string | null
                    body: string
                    is_active: boolean
                    created_by: string | null
                    created_at: string
                    updated_at: string
                }
                Insert: {
                    id?: string
                    name: string
                    channel: 'email' | 'whatsapp' | 'both'
                    subject?: string | null
                    body: string
                    is_active?: boolean
                    created_by?: string | null
                    created_at?: string
                    updated_at?: string
                }
                Update: {
                    id?: string
                    name?: string
                    channel?: 'email' | 'whatsapp' | 'both'
                    subject?: string | null
                    body?: string
                    is_active?: boolean
                    created_by?: string | null
                    created_at?: string
                    updated_at?: string
                }
            }
            lead_message_attachments: {
                Row: {
                    id: string
                    template_id: string
                    file_name: string
                    file_path: string
                    mime_type: string | null
                    size_bytes: number | null
                    created_at: string
                }
                Insert: {
                    id?: string
                    template_id: string
                    file_name: string
                    file_path: string
                    mime_type?: string | null
                    size_bytes?: number | null
                    created_at?: string
                }
                Update: {
                    id?: string
                    template_id?: string
                    file_name?: string
                    file_path?: string
                    mime_type?: string | null
                    size_bytes?: number | null
                    created_at?: string
                }
            }
            lead_message_logs: {
                Row: {
                    id: string
                    template_id: string | null
                    client_id: string | null
                    user_id: string | null
                    channel: 'email' | 'whatsapp'
                    destination: string | null
                    status: 'sent' | 'failed' | 'opened_external'
                    error_message: string | null
                    created_at: string
                }
                Insert: {
                    id?: string
                    template_id?: string | null
                    client_id?: string | null
                    user_id?: string | null
                    channel: 'email' | 'whatsapp'
                    destination?: string | null
                    status: 'sent' | 'failed' | 'opened_external'
                    error_message?: string | null
                    created_at?: string
                }
                Update: {
                    id?: string
                    template_id?: string | null
                    client_id?: string | null
                    user_id?: string | null
                    channel?: 'email' | 'whatsapp'
                    destination?: string | null
                    status?: 'sent' | 'failed' | 'opened_external'
                    error_message?: string | null
                    created_at?: string
                }
            }
            role_permissions: {
                Row: {
                    id: string
                    role: string
                    permission: string
                    created_at: string | null
                }
                Insert: {
                    id?: string
                    role: string
                    permission: string
                    created_at?: string | null
                }
                Update: {
                    id?: string
                    role?: string
                    permission?: string
                    created_at?: string | null
                }
            }
            user_permission_overrides: {
                Row: {
                    user_id: string
                    permission: string
                    effect: 'grant' | 'deny'
                    updated_by: string | null
                    updated_at: string
                }
                Insert: {
                    user_id: string
                    permission: string
                    effect: 'grant' | 'deny'
                    updated_by?: string | null
                    updated_at?: string
                }
                Update: {
                    user_id?: string
                    permission?: string
                    effect?: 'grant' | 'deny'
                    updated_by?: string | null
                    updated_at?: string
                }
            }
        }
        Functions: {
            apply_inventory_manual_adjustment: {
                Args: {
                    p_inventory_id: string
                    p_new_stock_qty: number
                    p_reason_code: string
                    p_reason_note?: string | null
                }
                Returns: Json
            }
            apply_inventory_manual_receipt: {
                Args: {
                    p_shipment_id?: string | null
                    p_lines?: Json
                    p_reason_note?: string | null
                }
                Returns: Json
            }
            get_inventory_rotation_metrics: {
                Args: {
                    p_days?: number | null
                    p_search?: string | null
                    p_only_alerts?: boolean | null
                }
                Returns: {
                    inventory_id: string
                    sku: string
                    name: string
                    category: string
                    stock_qty: number
                    min_stock_alert: number
                    target_coverage_days: number
                    units_sold_window: number
                    avg_daily_sales: number
                    days_of_coverage: number | null
                    suggested_reorder_qty: number
                    alert_level: string
                    last_sale_at: string | null
                    sales_count_window: number
                    has_open_request: boolean
                    linked_open_request_id: string | null
                }[]
            }
            create_purchase_order: {
                Args: {
                    p_payload: Json
                }
                Returns: Json
            }
            cancel_order_and_reopen_quotation: {
                Args: {
                    p_order_id: string
                    p_reason?: string | null
                }
                Returns: Json
            }
            mark_order_courier_shipment: {
                Args: {
                    p_order_id: string
                    p_courier_name: string
                    p_tracking_number: string
                }
                Returns: Json
            }
            search_clients_readonly: {
                Args: {
                    p_search: string
                }
                Returns: {
                    id: string
                    name: string
                    rut: string | null
                    phone: string | null
                    email: string | null
                    address: string | null
                    comuna: string | null
                    office: string | null
                    seller_name: string | null
                }[]
            }
            sync_role_permissions: {
                Args: {
                    p_rows: Json
                }
                Returns: number
            }
            set_user_permission_overrides: {
                Args: {
                    p_user_id: string
                    p_overrides: Json
                }
                Returns: number
            }
            mark_delivery_route_item_closed: {
                Args: {
                    p_route_item_id: string
                    p_proof_photo_url?: string | null
                    p_attempted_at?: string | null
                    p_lat?: number | null
                    p_lng?: number | null
                    p_notes?: string | null
                }
                Returns: Json
            }
        }
    }
}
